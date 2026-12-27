import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { localPrivateStorage, assertValidStorageKey } from "../server/storage.js";
import { cleanupOrphanDocuments } from "../server/documents.js";
import { isDue } from "../fields.js";

const PDF_BYTES = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

async function docFixture(t) {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "shortlane-docs-"));
  const storage = localPrivateStorage(tempDir);
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "docs_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const app = createApp(db, crypto.randomUUID() + crypto.randomUUID(), mailbox, null, "ab".repeat(32), null, { storage });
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
    const upload = async ({ type, label, baseDocumentId, filename, bytes, mime = "application/pdf" }) => {
      const form = new FormData();
      form.append("type", type);
      if (label) form.append("label", label);
      if (baseDocumentId) form.append("baseDocumentId", baseDocumentId);
      form.append("file", new Blob([bytes], { type: mime }), filename);
      const res = await fetch(base + "/documents", {
        method: "POST",
        headers: { cookie, "X-Shortlane": "1" },
        body: form,
      });
      capture(res);
      return res;
    };
    const download = (id) =>
      fetch(base + "/documents/" + encodeURIComponent(id) + "/download", {
        method: "GET",
        headers: { cookie, "X-Shortlane": "1" },
      });
    const registerAndVerify = async (email) => {
      assert.equal((await json("POST", "/auth/register", { email, password: "test-password-1" })).status, 201);
      const code = mailbox.messages.filter((m) => m.to === email).at(-1).code;
      assert.equal((await json("POST", "/auth/verify-email", { code })).status, 200);
    };
    return { json, upload, download, registerAndVerify };
  }

  return { db, storage, browser };
}

test("storage adapter rejects path traversal keys and blocks storing inside dist/", () => {
  assert.throws(() => assertValidStorageKey("../etc/passwd"));
  assert.throws(() => assertValidStorageKey("abc/def"));
  assert.throws(() => localPrivateStorage(path.resolve("dist/uploads")));
});

test("private document library enforces auth, blocks disguised/oversized files, cleans orphans, preserves immutable resume versions and computes conversion stats", async (t) => {
  const { db, storage, browser } = await docFixture(t);
  const alice = browser();
  const bob = browser();

  assert.equal((await alice.json("GET", "/documents")).status, 401);
  await alice.registerAndVerify("alice@example.org");
  await bob.registerAndVerify("bob@example.org");

  // Disguised file (HTML/executable content pretending to be PDF) rejected
  const disguised = await alice.upload({
    type: "resume",
    label: "Fake",
    filename: "resume.pdf",
    bytes: Buffer.from("<html><script>alert(1)</script></html>"),
  });
  assert.equal(disguised.status, 400);

  // PNG disallowed for resume
  const wrongType = await alice.upload({
    type: "resume",
    label: "Img",
    filename: "resume.png",
    bytes: PNG_BYTES,
    mime: "image/png",
  });
  assert.equal(wrongType.status, 400);

  // Oversized resume (>5 MB) rejected with 413
  const oversizedBytes = Buffer.concat([PDF_BYTES, Buffer.alloc(5 * 1024 * 1024 + 10)]);
  const oversized = await alice.upload({
    type: "resume",
    label: "Too big",
    filename: "big.pdf",
    bytes: oversizedBytes,
  });
  assert.equal(oversized.status, 413);

  // Upload valid resume v1
  const v1Res = await alice.upload({
    type: "resume",
    label: "Backend Resume",
    filename: "backend.pdf",
    bytes: PDF_BYTES,
  });
  assert.equal(v1Res.status, 201);
  const v1 = await v1Res.json();
  assert.equal(v1.version, 1);
  assert.equal(v1.immutable, true);
  assert.equal(v1.storageKey, undefined, "storageKey must never be exposed");

  // Upload certificate PNG
  const certRes = await alice.upload({
    type: "certificate",
    label: "AWS Cert",
    filename: "cert.png",
    bytes: PNG_BYTES,
    mime: "image/png",
  });
  assert.equal(certRes.status, 201);
  const cert = await certRes.json();

  // Forbidden downloads: Bob cannot download or delete Alice's files
  assert.equal((await bob.download(v1.id)).status, 404);
  assert.equal((await bob.json("DELETE", "/documents/" + v1.id)).status, 404);

  // Authorized download succeeds with nosniff + attachment + no-store
  const dl = await alice.download(v1.id);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get("x-content-type-options"), "nosniff");
  assert.equal(dl.headers.get("cache-control"), "private, no-store");
  assert.match(dl.headers.get("content-disposition"), /attachment; filename="backend\.pdf"/);
  assert.deepEqual(Buffer.from(await dl.arrayBuffer()), PDF_BYTES);

  // Link resume v1 to two applications (one reaches Interview)
  const appA = await (await alice.json("POST", "/applications", {
    company: "Alpha", role: "SWE", stage: "Applied", followUp: "2027-01-10", resumeDocumentId: v1.id,
  })).json();
  await alice.json("POST", "/applications", {
    company: "Beta", role: "SWE", stage: "Interview", followUp: "2027-01-12", resumeDocumentId: v1.id,
  });
  assert.equal(isDue(appA, "2027-01-10"), true);

  // Bob cannot link Alice's resume version to his application
  assert.equal((await bob.json("POST", "/applications", {
    company: "Evil", role: "SWE", stage: "Applied", resumeDocumentId: v1.id,
  })).status, 404);

  // Version replacement creates immutable v2 while preserving v1 link on Alpha & Beta
  const v2Bytes = Buffer.from("%PDF-1.7\n% updated v2\n%%EOF\n");
  const v2Res = await alice.upload({
    type: "resume",
    baseDocumentId: v1.id,
    filename: "backend-v2.pdf",
    bytes: v2Bytes,
  });
  assert.equal(v2Res.status, 201);
  const v2 = await v2Res.json();
  assert.equal(v2.version, 2);
  assert.equal(v2.familyId, v1.familyId);
  assert.equal(v2.label, "Backend Resume");

  // Earlier applications remain linked to v1
  const appAAfter = await (await alice.json("GET", "/applications/" + appA._id)).json();
  assert.equal(String(appAAfter.resumeDocumentId), v1.id);

  // Deleting linked v1 is blocked (409)
  assert.equal((await alice.json("DELETE", "/documents/" + v1.id)).status, 409);

  // Link v2 to 1 application (Offer counts as reaching interview)
  await alice.json("POST", "/applications", {
    company: "Gamma", role: "SWE", stage: "Offer", resumeDocumentId: v2.id,
  });

  // Stats report usage and interview conversion with sample sizes
  const stats = (await (await alice.json("GET", "/documents/stats")).json()).resumeStats;
  const s1 = stats.find((s) => s.documentId === v1.id);
  const s2 = stats.find((s) => s.documentId === v2.id);
  assert.equal(s1.applicationsCount, 2);
  assert.equal(s1.interviewsReached, 1);
  assert.equal(s1.interviewConversionRate, 50);
  assert.equal(s2.applicationsCount, 1);
  assert.equal(s2.interviewsReached, 1);
  assert.equal(s2.offersCount, 1);
  assert.equal(s2.interviewConversionRate, 100);

  // Orphan cleanup removes unreferenced files from private storage without touching active files
  await storage.put("deadbeef-dead-beef-dead-beefdeadbeef", Buffer.from("orphan"));
  const cleanup = await cleanupOrphanDocuments(db, storage);
  assert.equal(cleanup.removed, 1);
  assert.equal(await storage.exists("deadbeef-dead-beef-dead-beefdeadbeef"), false);

  // Deleting unlinked certificate removes both DB row and stored bytes
  assert.equal((await alice.json("DELETE", "/documents/" + cert.id)).status, 204);
  assert.equal((await alice.download(cert.id)).status, 404);
});
