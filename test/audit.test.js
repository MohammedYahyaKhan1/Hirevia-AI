import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MongoClient, ObjectId } from "mongodb";
import { createApp } from "../server/app.js";
import { collections, ensureIndexes } from "../server/auth.js";
import { fakeMailbox } from "../server/mail.js";
import { bootstrapAdmin } from "../server/bootstrap-admin.js";
import { localPrivateStorage } from "../server/storage.js";
import { redactMetadata } from "../server/audit.js";

test("redactMetadata removes secrets, resume contents, storage keys, and message text", () => {
  const cleaned = redactMetadata({
    okField: "safe",
    password: "super-secret-password",
    apiKey: "sk-123",
    storageKey: "abcd-efgh",
    resumeText: "Full private resume text",
    messageText: "Private chat message",
    notes: "Secret negotiation note",
    nested: { token: "jwt-token", count: 2 },
  });
  assert.equal(cleaned.okField, "safe");
  assert.equal(cleaned.password, "[REDACTED]");
  assert.equal(cleaned.apiKey, "[REDACTED]");
  assert.equal(cleaned.storageKey, "[REDACTED]");
  assert.equal(cleaned.resumeText, "[REDACTED]");
  assert.equal(cleaned.messageText, "[REDACTED]");
  assert.equal(cleaned.notes, "[REDACTED]");
  assert.equal(cleaned.nested.token, "[REDACTED]");
  assert.equal(cleaned.nested.count, 2);
});

test("audit logs: success & denied actions, redaction, request IDs, retention, access control, immutability and Due now", async (t) => {
  const storageDir = await mkdtemp(path.join(tmpdir(), "shortlane-audit-"));
  const storage = localPrivateStorage(storageDir);
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "audit_" + Date.now() + "_" + Math.floor(Math.random() * 1e6) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const app = createApp(
    db,
    "test-jwt-secret-with-at-least-32-characters-audit",
    mailbox,
    null,
    "78".repeat(32),
    null,
    { storage },
  );
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections?.();
    server.close();
    try { await Promise.all(Object.values(db).map((c) => c.drop())); }
    finally {
      await client.close();
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  function browser() {
    const jar = new Map();
    async function send(method, p, body, extraHeaders = {}) {
      const cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
      const res = await fetch(baseUrl + p, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(method !== "GET" && method !== "HEAD" ? { "X-Shortlane": "1" } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          ...extraHeaders,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      for (const raw of res.headers.getSetCookie()) {
        const [pair] = raw.split(";");
        const eq = pair.indexOf("=");
        if (eq > 0) {
          const k = pair.slice(0, eq).trim();
          const v = pair.slice(eq + 1).trim();
          if (v) jar.set(k, v);
          else jar.delete(k);
        }
      }
      return res;
    }
    async function registerVerified(email) {
      assert.equal((await send("POST", "/api/auth/register", { email, password: "strong-password-123" })).status, 201);
      const code = mailbox.messages.filter((m) => m.to === email).at(-1).code;
      assert.equal((await send("POST", "/api/auth/verify-email", { code })).status, 200);
      return (await (await send("GET", "/api/auth/me")).json()).id;
    }
    return { send, registerVerified };
  }

  const admin = browser();
  const officer = browser();
  const student = browser();
  const bob = browser();

  await admin.registerVerified("admin@audit.test");
  await officer.registerVerified("off@audit.test");
  const studentId = await student.registerVerified("stu@audit.test");
  await bob.registerVerified("bob@audit.test");
  await bootstrapAdmin(db, "admin@audit.test", "admin@audit.test");

  // 1. Denied & successful login with explicit request ID (no password leaked)
  const badLogin = await student.send("POST", "/api/auth/login", {
    email: "stu@audit.test",
    password: "WRONG-PASSWORD-SECRET-XYZ",
  }, { "X-Request-Id": "req-login-denied-01" });
  assert.equal(badLogin.status, 401);
  assert.equal(badLogin.headers.get("x-request-id"), "req-login-denied-01");

  const goodLogin = await student.send("POST", "/api/auth/login", {
    email: "stu@audit.test",
    password: "strong-password-123",
  }, { "X-Request-Id": "req-login-ok-02" });
  assert.equal(goodLogin.status, 200);

  // 2. Role, drive, eligibility, document, export and result actions
  const inst = await (await admin.send("POST", "/api/admin/institutions", { name: "Audit U" })).json();
  await admin.send("POST", "/api/admin/memberships", { email: "off@audit.test", role: "officer", status: "active", institutionId: inst.id });
  const stuMem = await (await admin.send("POST", "/api/admin/memberships", { email: "stu@audit.test", role: "student", status: "active", institutionId: inst.id })).json();

  await officer.send("PUT", `/api/officer/memberships/${stuMem.id}/verified-academic`, {
    cgpa: 8.5, cgpaScale: 10, backlogCount: 0, branch: "IT", graduationYear: 2027,
  });
  const drive = await (await officer.send("POST", "/api/officer/drives", {
    institutionId: inst.id, companyName: "Nimbus", role: "SDE", status: "open",
  })).json();
  await officer.send("PUT", `/api/officer/drives/${drive.id}/eligibility`, {
    rule: { minCgpa: 7.5, cgpaScale: 10, maxBacklogs: 2, branches: ["IT"], graduationYears: [2027] },
  });

  // Document download (success + denied foreign)
  const docId = new ObjectId();
  const key = crypto.randomUUID();
  await storage.put(key, Buffer.from("%PDF-1.4\n%SECRET-RESUME-BODY\n%%EOF"));
  await db.documents.insertOne({
    _id: docId, ownerId: new ObjectId(studentId), type: "resume", familyId: new ObjectId(),
    label: "CV", version: 1, immutable: true, originalName: "cv.pdf",
    mimeType: "application/pdf", size: 30, sha256: "h1", storageKey: key, createdAt: new Date(),
  });
  assert.equal((await student.send("GET", `/api/documents/${docId}/download`)).status, 200);
  assert.equal((await bob.send("GET", `/api/documents/${docId}/download`)).status, 404);

  // Personal application + Due now + export
  assert.equal((await student.send("POST", "/api/applications", {
    company: "Solo", role: "Dev", stage: "Applied", followUp: "2020-01-01",
  })).status, 201);
  assert.equal((await student.send("GET", "/api/exports/applications/xlsx")).status, 200);

  // 3. Access restrictions: student & officer DENIED from viewing audit logs
  assert.equal((await student.send("GET", "/api/admin/audit-logs")).status, 403);
  assert.equal((await officer.send("GET", "/api/admin/audit-logs")).status, 403);
  assert.equal((await bob.send("PUT", "/api/admin/audit-logs/retention", { retentionDays: 30 })).status, 403);

  // 4. Admin viewer sees all events, redacted, filterable by requestId / outcome / category
  const allLogs = await (await admin.send("GET", "/api/admin/audit-logs?limit=100")).json();
  assert.ok(allLogs.total >= 8);
  const serialized = JSON.stringify(allLogs);
  assert.ok(!serialized.includes("WRONG-PASSWORD-SECRET-XYZ"));
  assert.ok(!serialized.includes("strong-password-123"));
  assert.ok(!serialized.includes("SECRET-RESUME-BODY"));
  assert.ok(!serialized.includes(key));

  const byReq = await (await admin.send("GET", "/api/admin/audit-logs?requestId=req-login-denied-01")).json();
  assert.equal(byReq.total, 1);
  assert.equal(byReq.items[0].outcome, "denied");
  assert.equal(byReq.items[0].action, "auth.login");

  const deniedDocs = await (await admin.send("GET", "/api/admin/audit-logs?category=document&outcome=denied")).json();
  assert.equal(deniedDocs.total, 1);

  const exportsLog = await (await admin.send("GET", "/api/admin/audit-logs?category=export")).json();
  assert.ok(exportsLog.total >= 1);

  const eligLog = await (await admin.send("GET", "/api/admin/audit-logs?category=eligibility")).json();
  assert.ok(eligLog.total >= 2);

  // 5. No ordinary update or delete API for audit records -> 405 Method Not Allowed
  const sampleId = allLogs.items[0].id;
  assert.equal((await admin.send("PUT", `/api/admin/audit-logs/${sampleId}`, { action: "tamper" })).status, 405);
  assert.equal((await admin.send("PATCH", `/api/admin/audit-logs/${sampleId}`, { outcome: "success" })).status, 405);
  assert.equal((await admin.send("DELETE", `/api/admin/audit-logs/${sampleId}`)).status, 405);
  assert.equal((await admin.send("DELETE", "/api/admin/audit-logs")).status, 405);

  // 6. Retention settings validation & persistence
  assert.equal((await admin.send("PUT", "/api/admin/audit-logs/retention", { retentionDays: 2 })).status, 400);
  const retUpd = await admin.send("PUT", "/api/admin/audit-logs/retention", { retentionDays: 180 });
  assert.equal(retUpd.status, 200);
  assert.equal((await retUpd.json()).retentionDays, 180);
  assert.equal((await (await admin.send("GET", "/api/admin/audit-logs/retention")).json()).retentionDays, 180);

  // 7. Due now preserved
  const dueCheck = await (await student.send("GET", "/api/applications?due=now&today=2026-12-23")).json();
  assert.equal(dueCheck.counts.dueNow, 1);
});
