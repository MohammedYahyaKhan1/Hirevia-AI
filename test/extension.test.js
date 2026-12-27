import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { extractFromPageSnapshot } from "../extension/extractor.js";
import { isDue } from "../fields.js";

test("extension manifest uses activeTab only with zero browsing history permissions", () => {
  const manifest = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes("activeTab"));
  assert.ok(!manifest.permissions.includes("history"));
  assert.ok(!manifest.permissions.includes("tabs"));
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.background, undefined);
});

test("extractor parses JobPosting JSON-LD, handles missing fields, and rejects unsupported pages", () => {
  const postingHtml = readFileSync(new URL("../extension/fixtures/sample-job-posting.html", import.meta.url), "utf8");
  const jsonLd = postingHtml.match(/<script type="application\/ld\+json">([\s\S]+?)<\/script>/)[1];
  const structured = extractFromPageSnapshot({
    url: "https://careers.nimbus.example/jobs/101",
    jsonLdBlocks: [jsonLd],
  });
  assert.equal(structured.supported, true);
  assert.equal(structured.source, "JobPosting");
  assert.equal(structured.company, "Nimbus Cloud");
  assert.equal(structured.role, "Frontend Developer Intern");
  assert.equal(structured.requisitionId, "NIM-2027-01");
  assert.equal(structured.workMode, "remote");

  const minimal = extractFromPageSnapshot({
    url: "https://careers.kestrel.example/jobs/102",
    h1: "Backend Engineer at Kestrel Data",
  });
  assert.equal(minimal.supported, true);
  assert.equal(minimal.role, "Backend Engineer");
  assert.equal(minimal.company, "Kestrel Data");
  assert.equal(minimal.location, ""); // missing field stays blank for manual edit

  const unsupported = extractFromPageSnapshot({ url: "chrome://settings" });
  assert.equal(unsupported.supported, false);
  assert.match(unsupported.reason, /unsupported/i);

  const empty = extractFromPageSnapshot({ url: "https://news.example/article" });
  assert.equal(empty.supported, false);
});

test("extension token API supports limited save-job, duplicate detection, expired/revoked tokens, and preserves Due now", async (t) => {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "ext_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const server = createServer(createApp(db, crypto.randomUUID() + crypto.randomUUID(), mailbox)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  t.after(async () => {
    server.close();
    try { await Promise.all(Object.values(db).map((c) => c.drop())); }
    finally { await client.close(); }
  });

  let cookie = "";
  const req = async (method, p, body, bearer = null) => {
    const res = await fetch(base + p, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Shortlane": "1",
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : { cookie }),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!bearer) {
      const sc = res.headers.getSetCookie?.() || [];
      if (sc.length) cookie = sc.map((c) => c.split(";")[0]).join("; ");
    }
    return res;
  };

  await req("POST", "/auth/register", { email: "alice@example.org", password: "test-password-1" });
  await req("POST", "/auth/verify-email", { code: mailbox.messages.at(-1).code });

  // Existing application for duplicate detection & Due now check
  const existingApp = await (await req("POST", "/applications", {
    company: "Nimbus Cloud",
    role: "Frontend Developer Intern",
    stage: "Applied",
    followUp: "2027-01-10",
  })).json();

  // Mint limited revocable extension token
  const created = await (await req("POST", "/extension/tokens", { label: "Chrome", expiresInDays: 30 })).json();
  assert.match(created.token, /^slx_[a-f0-9]{64}$/);
  assert.deepEqual(created.scopes, ["jobs:save"]);

  // Token list never exposes plaintext or hash
  const listed = (await (await req("GET", "/extension/tokens")).json()).items;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].token, undefined);
  assert.equal(listed[0].tokenHash, undefined);

  // Missing required fields rejected
  assert.equal((await req("POST", "/extension/save-job", { company: "", role: "" }, created.token)).status, 400);

  // First save succeeds and detects matching existing application
  const payload = {
    company: "Nimbus Cloud",
    role: "Frontend Developer Intern",
    location: "Bengaluru",
    workMode: "remote",
    sourceUrl: "https://careers.nimbus.example/jobs/101",
    externalId: "NIM-2027-01",
    notes: "Saved via extension preview",
  };
  const s1 = await req("POST", "/extension/save-job", payload, created.token);
  assert.equal(s1.status, 201);
  const b1 = await s1.json();
  assert.equal(b1.duplicate, false);
  assert.equal(b1.duplicateApplication.id, existingApp._id);

  // Duplicate save returns 200 duplicate:true without creating a second bookmark
  const s2 = await req("POST", "/extension/save-job", payload, created.token);
  assert.equal(s2.status, 200);
  assert.equal((await s2.json()).duplicate, true);
  assert.equal((await (await req("GET", "/jobs/saved")).json()).items.length, 1);

  // Expired token rejected with 401
  await db.extensionTokens.updateOne({ ownerId: (await db.users.findOne({ email: "alice@example.org" }))._id }, {
    $set: { expiresAt: new Date(Date.now() - 60000) },
  });
  assert.equal((await req("POST", "/extension/save-job", payload, created.token)).status, 401);

  // Restore expiry then revoke token -> rejected with 401
  await db.extensionTokens.updateOne({ ownerId: (await db.users.findOne({ email: "alice@example.org" }))._id }, {
    $set: { expiresAt: new Date(Date.now() + 86400000) },
  });
  assert.equal((await req("DELETE", "/extension/tokens/" + created.id)).status, 204);
  assert.equal((await req("POST", "/extension/save-job", payload, created.token)).status, 401);

  // Due now preserved
  assert.equal(isDue(existingApp, "2027-01-09"), false);
  assert.equal(isDue(existingApp, "2027-01-10"), true);
});
