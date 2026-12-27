import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import PDFDocument from "pdfkit";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { localPrivateStorage } from "../server/storage.js";
import { detectInventedMetrics, fakeAiAdapter } from "../server/aiAdapter.js";
import { isDue } from "../fields.js";

function buildPdf(text) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40 });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.fontSize(12).text(text);
    doc.end();
  });
}

async function coverLetterFixture(t, aiAdapter = fakeAiAdapter({ mode: "ok" })) {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "shortlane-cl-"));
  const storage = localPrivateStorage(tempDir);
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "cl_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const app = createApp(db, crypto.randomUUID() + crypto.randomUUID(), mailbox, null, "ab".repeat(32), null, {
    storage,
    aiAdapter,
    env: { AI_DAILY_QUOTA: "10" },
  });
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";

  t.after(async () => {
    server.close();
    try {
      await Promise.all(Object.values(db).map((c) => c.drop()));
    } finally {
      await client.close();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  function browser() {
    let cookie = "";
    const capture = (res) => {
      const sc = res.headers.getSetCookie?.() || [];
      if (sc.length) cookie = sc.map((c) => c.split(";")[0]).join("; ");
    };
    const json = async (method, p, body) => {
      const res = await fetch(base + p, {
        method,
        headers: { "Content-Type": "application/json", cookie, "X-Shortlane": "1" },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      capture(res);
      return res;
    };
    const pdf = (p) => fetch(base + p, { method: "GET", headers: { cookie, "X-Shortlane": "1" } });
    const uploadPdf = async (label, bytes) => {
      const form = new FormData();
      form.append("type", "resume");
      form.append("label", label);
      form.append("file", new Blob([bytes], { type: "application/pdf" }), "resume.pdf");
      const res = await fetch(base + "/documents", {
        method: "POST",
        headers: { cookie, "X-Shortlane": "1" },
        body: form,
      });
      capture(res);
      assert.equal(res.status, 201);
      return res.json();
    };
    const registerAndVerify = async (email) => {
      assert.equal((await json("POST", "/auth/register", { email, password: "test-password-1" })).status, 201);
      const code = mailbox.messages.filter((m) => m.to === email).at(-1).code;
      assert.equal((await json("POST", "/auth/verify-email", { code })).status, 200);
    };
    return { json, pdf, uploadPdf, registerAndVerify };
  }

  return { aiAdapter, browser };
}

test("detectInventedMetrics flags fabricated numbers not present in supplied facts", () => {
  const source = "Built React and Node.js apps reducing build time by 20%.";
  const flagged = detectInventedMetrics(
    "I improved latency by 20% and grew revenue by 450% across 250,000 users.",
    source,
  );
  assert.ok(!flagged.includes("20%"));
  assert.ok(flagged.includes("450%"));
  assert.ok(flagged.some((m) => m.includes("250,000")));
});

test("cover letter generator flags missing recruiter/experience, catches invented metrics, preserves manual edits on regenerate and timeout, exports PDF and isolates owners", async (t) => {
  const ai = fakeAiAdapter({ mode: "ok" });
  const { browser } = await coverLetterFixture(t, ai);
  const alice = browser();
  const bob = browser();

  assert.equal((await alice.json("GET", "/cover-letters")).status, 401);
  await alice.registerAndVerify("alice@example.org");
  await bob.registerAndVerify("bob@example.org");

  // Profile with NO work experience
  await alice.json("PUT", "/me/profile", { name: "Alice Student", skills: ["React", "Node.js"] });
  const app = await (await alice.json("POST", "/applications", {
    company: "Nimbus", role: "Frontend Developer", stage: "Applied", followUp: "2027-01-10",
  })).json();

  const pdfBytes = await buildPdf("Alice Student\nalice@example.org\nProjects: Built a React task tracker.");
  const resume = await alice.uploadPdf("Student Resume", pdfBytes);

  // Preview shows redacted payload and flags missing recruiter name + no work experience
  const preview = await (await alice.json("POST", "/cover-letters/preview", {
    company: "Nimbus",
    role: "Frontend Developer",
    recruiterName: "",
    tone: "professional",
    documentId: resume.id,
    jobDescription: "Build React interfaces.",
  })).json();
  assert.ok(preview.missingDetails.some((m) => /recruiter/i.test(m)));
  assert.ok(preview.missingDetails.some((m) => /no work experience/i.test(m)));
  assert.ok(!preview.willSend.redactedResumePreview.includes("alice@example.org"));

  // Consent required
  assert.equal((await alice.json("POST", "/cover-letters/generate", {
    company: "Nimbus", role: "Frontend Developer", tone: "professional", consentExternalAi: false,
  })).status, 400);

  // Generate v1 with no recruiter name and no work experience
  const genRes = await alice.json("POST", "/cover-letters/generate", {
    company: "Nimbus",
    role: "Frontend Developer",
    recruiterName: "",
    tone: "professional",
    documentId: resume.id,
    jobDescription: "Build React interfaces.",
    consentExternalAi: true,
  });
  assert.equal(genRes.status, 201);
  const v1 = await genRes.json();
  assert.equal(v1.currentVersion, 1);
  assert.match(v1.currentDraft, /Dear Hiring Team,/);
  assert.match(v1.currentDraft, /do not have prior formal work experience/i);
  assert.equal(v1.inventedMetrics.length, 0);

  // Manual edit saves as v2 while preserving v1
  const manualText = "Dear Hiring Team,\n\nThis is my carefully hand-edited draft for Nimbus.\n\nSincerely,\nAlice Student";
  const editRes = await alice.json("PUT", "/cover-letters/" + v1.id, { content: manualText });
  assert.equal(editRes.status, 200);
  const v2 = await editRes.json();
  assert.equal(v2.currentVersion, 2);
  assert.equal(v2.versions.length, 2);
  assert.equal(v2.versions[1].source, "manual");
  assert.equal(v2.currentDraft, manualText);

  // Provider timeout returns 504 and preserves manual edit untouched
  ai.setMode("timeout");
  const timeoutRes = await alice.json("POST", `/cover-letters/${v1.id}/regenerate`, {
    tone: "concise",
    consentExternalAi: true,
  });
  assert.equal(timeoutRes.status, 504);
  const afterTimeout = (await (await alice.json("GET", "/cover-letters")).json()).items[0];
  assert.equal(afterTimeout.currentVersion, 2);
  assert.equal(afterTimeout.currentDraft, manualText);

  // Regenerate returning invented metrics saves v3 with warnings AND preserves v2 manual edit
  ai.setMode("invented_metrics");
  const regenRes = await alice.json("POST", `/cover-letters/${v1.id}/regenerate`, {
    tone: "concise",
    consentExternalAi: true,
  });
  assert.equal(regenRes.status, 200);
  const v3 = await regenRes.json();
  assert.equal(v3.currentVersion, 3);
  assert.equal(v3.versions.length, 3);
  assert.ok(v3.inventedMetrics.includes("450%"));
  assert.ok(v3.warnings.length > 0);
  assert.equal(v3.versions.find((v) => v.version === 2).content, manualText, "Manual edit must be preserved");

  // Bob cannot view, edit, regenerate, export PDF, or delete Alice's letter
  assert.deepEqual((await (await bob.json("GET", "/cover-letters")).json()).items, []);
  assert.equal((await bob.json("PUT", "/cover-letters/" + v1.id, { content: "stolen" })).status, 404);
  assert.equal((await bob.pdf(`/cover-letters/${v1.id}/pdf`)).status, 404);
  assert.equal((await bob.json("DELETE", "/cover-letters/" + v1.id)).status, 404);

  // Authorized PDF export streams valid PDF bytes with nosniff + attachment
  const pdfRes = await alice.pdf(`/cover-letters/${v1.id}/pdf?version=2`);
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers.get("content-type"), "application/pdf");
  assert.equal(pdfRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(pdfRes.headers.get("cache-control"), "private, no-store");
  const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
  assert.equal(pdfBuf.subarray(0, 5).toString("ascii"), "%PDF-");

  // Due now behaviour preserved
  assert.equal(isDue(app, "2027-01-09"), false);
  assert.equal(isDue(app, "2027-01-10"), true);

  // Delete cleanly
  assert.equal((await alice.json("DELETE", "/cover-letters/" + v1.id)).status, 204);
});
