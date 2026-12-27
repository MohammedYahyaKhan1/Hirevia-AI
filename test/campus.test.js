import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient, ObjectId } from "mongodb";
import { createApp } from "../server/app.js";
import { collections, ensureIndexes } from "../server/auth.js";
import { fakeMailbox } from "../server/mail.js";
import { bootstrapAdmin } from "../server/bootstrap-admin.js";

const uri = process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test";
const secret = "test-jwt-secret-with-at-least-32-characters-campus";

function createClient(baseUrl) {
  const jar = new Map();
  async function send(method, path, body) {
    const cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await fetch(baseUrl + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(method !== "GET" && method !== "HEAD" ? { "X-Shortlane": "1" } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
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
  return { send, jar };
}

async function registerVerified(baseUrl, mailbox, email, password = "strong-password-123") {
  const c = createClient(baseUrl);
  const reg = await c.send("POST", "/api/auth/register", { email, password });
  assert.equal(reg.status, 201);
  const user = await reg.json();
  const code = mailbox.messages.filter((m) => m.to === email).at(-1)?.code;
  assert.ok(code, "expected verification code for " + email);
  const ver = await c.send("POST", "/api/auth/verify-email", { code });
  assert.equal(ver.status, 200);
  return { client: c, user };
}

test("campus roles: bootstrap, self-promote rejection, cross-college isolation, revocation, and private data protection", async (t) => {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  const prefix = "campus_" + Date.now() + "_" + Math.floor(Math.random() * 1e6) + "_";
  const db = collections(client.db(), prefix);
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const app = createApp(db, secret, mailbox, null, "ab".repeat(32), null);
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections?.();
    server.close();
    try { await Promise.all(Object.values(db).map((c) => c.drop())); }
    finally { await client.close(); }
  });

  {
    // 1. Register accounts (all start as student; /api/auth/me shape preserved)
    const admin = await registerVerified(baseUrl, mailbox, "admin@shortlane.test");
    const officerA = await registerVerified(baseUrl, mailbox, "officer-a@college-a.test");
    const officerB = await registerVerified(baseUrl, mailbox, "officer-b@college-b.test");
    const studentA = await registerVerified(baseUrl, mailbox, "student-a@college-a.test");
    const studentA2 = await registerVerified(baseUrl, mailbox, "student-a2@college-a.test");
    const studentB = await registerVerified(baseUrl, mailbox, "student-b@college-b.test");

    // Unverified user cannot be bootstrapped
    const unverifiedClient = createClient(baseUrl);
    await unverifiedClient.send("POST", "/api/auth/register", { email: "unverified@shortlane.test", password: "strong-password-123" });
    await assert.rejects(() => bootstrapAdmin(db, "unverified@shortlane.test", "unverified@shortlane.test"), /verified/i);

    // 2. Explicit one-time admin bootstrap (dry-run then confirm, then blocked on repeat)
    const dryRun = await bootstrapAdmin(db, "admin@shortlane.test");
    assert.equal(dryRun.dryRun, true);
    assert.equal(dryRun.role, "admin");
    assert.equal(await db.memberships.countDocuments({ role: "admin", status: "active" }), 0);

    const bootstrapped = await bootstrapAdmin(db, "admin@shortlane.test", "admin@shortlane.test");
    assert.equal(bootstrapped.dryRun, false);
    assert.equal(bootstrapped.role, "admin");

    await assert.rejects(
      () => bootstrapAdmin(db, "student-a@college-a.test", "student-a@college-a.test"),
      /already been completed|already exists/i,
    );

    // Admin cannot revoke the last active admin
    const selfRevoke = await admin.client.send("PATCH", `/api/admin/memberships/${bootstrapped.membershipId}`, { status: "revoked" });
    assert.equal(selfRevoke.status, 409);

    // 3. Admin creates two institutions
    const instARes = await admin.client.send("POST", "/api/admin/institutions", { name: "Alpha Institute", domain: "college-a.test" });
    assert.equal(instARes.status, 201);
    const instA = await instARes.json();

    const instBRes = await admin.client.send("POST", "/api/admin/institutions", { name: "Beta College", domain: "college-b.test" });
    assert.equal(instBRes.status, 201);
    const instB = await instBRes.json();

    // 4. Student attempts to self-promote -> rejected!
    assert.equal(
      (await studentA.client.send("POST", "/api/campus/memberships/request", { institutionId: instA.id, role: "admin" })).status,
      400,
    );
    assert.equal(
      (await studentA.client.send("POST", "/api/campus/memberships/request", { institutionId: instA.id, role: "officer" })).status,
      400,
    );
    assert.equal(
      (await studentA.client.send("POST", "/api/campus/memberships/request", { institutionId: instA.id, status: "active" })).status,
      400,
    );
    // Direct API access to officer/admin routes denied for students
    assert.equal((await studentA.client.send("GET", "/api/admin/overview")).status, 403);
    assert.equal((await studentA.client.send("GET", `/api/officer/overview?institutionId=${instA.id}`)).status, 403);

    // Valid student membership request starts as pending
    const reqRes = await studentA.client.send("POST", "/api/campus/memberships/request", { institutionId: instA.id });
    assert.equal(reqRes.status, 201);
    const studentAMem = await reqRes.json();
    assert.equal(studentAMem.role, "student");
    assert.equal(studentAMem.status, "pending");

    // 5. Admin assigns officers to separate colleges and activates student A2 (no sharing) & student B
    const offAMemRes = await admin.client.send("POST", "/api/admin/memberships", {
      email: "officer-a@college-a.test", role: "officer", status: "active", institutionId: instA.id,
    });
    assert.equal(offAMemRes.status, 201);
    const offAMem = await offAMemRes.json();

    assert.equal(
      (await admin.client.send("POST", "/api/admin/memberships", {
        email: "officer-b@college-b.test", role: "officer", status: "active", institutionId: instB.id,
      })).status,
      201,
    );
    assert.equal(
      (await admin.client.send("POST", "/api/admin/memberships", {
        email: "student-a2@college-a.test", role: "student", status: "active", institutionId: instA.id,
      })).status,
      201,
    );
    const studentBMemRes = await admin.client.send("POST", "/api/admin/memberships", {
      email: "student-b@college-b.test", role: "student", status: "active", institutionId: instB.id,
    });
    assert.equal(studentBMemRes.status, 201);
    const studentBMem = await studentBMemRes.json();

    // Officer cannot access admin endpoints or promote students
    assert.equal((await officerA.client.send("GET", "/api/admin/overview")).status, 403);
    assert.equal(
      (await officerA.client.send("PATCH", `/api/officer/memberships/${studentAMem.id}`, { status: "active", role: "officer" })).status,
      403,
    );

    // Officer A approves Student A in College A
    const approveRes = await officerA.client.send("PATCH", `/api/officer/memberships/${studentAMem.id}`, { status: "active" });
    assert.equal(approveRes.status, 200);

    // Student A updates profile and creates private application with secret note + private document record
    assert.equal(
      (await studentA.client.send("PUT", "/api/me/profile", {
        name: "Asha Rao", branch: "CSE", graduationYear: 2027, cgpa: 8.6, cgpaScale: 10, skills: ["React", "Node.js"],
      })).status,
      200,
    );
    const secretNote = "TOP_SECRET_OFFER_NEGOTIATION_999";
    const appRes = await studentA.client.send("POST", "/api/applications", {
      company: "SecretCorp",
      role: "Staff Intern",
      stage: "Interview",
      followUp: "2020-01-01",
      notes: secretNote,
    });
    assert.equal(appRes.status, 201);
    const studentAApp = await appRes.json();

    const privateDocId = new ObjectId();
    await db.documents.insertOne({
      _id: privateDocId,
      ownerId: new ObjectId(studentA.user.id),
      type: "resume",
      familyId: new ObjectId(),
      label: "Private Resume",
      version: 1,
      immutable: true,
      originalName: "secret-resume.pdf",
      mimeType: "application/pdf",
      size: 1234,
      sha256: "abc123",
      storageKey: "private-key-do-not-expose",
      createdAt: new Date(),
    });

    // Enable academic profile sharing for Student A only
    assert.equal(
      (await studentA.client.send("PATCH", `/api/campus/memberships/${studentAMem.id}/sharing`, { sharingApproved: true })).status,
      200,
    );

    // 6. Officer A manages drives, sees ONLY approved Student A, and sees ZERO private notes/docs/apps
    const driveARes = await officerA.client.send("POST", "/api/officer/drives", {
      institutionId: instA.id,
      companyName: "Nimbus Cloud",
      role: "SDE Intern",
      packageInr: 800000,
      eligibility: "CSE 2027, CGPA 7.5+",
      scheduleAt: "2027-01-15T10:00:00.000Z",
      status: "open",
    });
    assert.equal(driveARes.status, 201);
    const driveA = await driveARes.json();

    const studentsRes = await officerA.client.send("GET", `/api/officer/students?institutionId=${instA.id}`);
    assert.equal(studentsRes.status, 200);
    const studentsJson = await studentsRes.json();
    assert.equal(studentsJson.approved.length, 1);
    assert.equal(studentsJson.approved[0].email, "student-a@college-a.test");
    assert.equal(studentsJson.approved[0].cgpa, 8.6);
    assert.equal(studentsJson.activeHiddenCount, 1);
    assert.ok(!JSON.stringify(studentsJson).includes(secretNote));
    assert.ok(!JSON.stringify(studentsJson).includes("private-key-do-not-expose"));
    assert.ok(!JSON.stringify(studentsJson).includes("SecretCorp"));

    const reportRes = await officerA.client.send("GET", `/api/officer/reports?institutionId=${instA.id}`);
    assert.equal(reportRes.status, 200);
    const reportJson = await reportRes.json();
    assert.equal(reportJson.students.approvedCount, 1);
    assert.equal(reportJson.students.averageCgpaScale10, 8.6);
    assert.equal(reportJson.drives.byStatus.open, 1);

    // Student A sees College A's open drive in campus context
    const ctxRes = await studentA.client.send("GET", "/api/campus/context");
    assert.equal(ctxRes.status, 200);
    const ctx = await ctxRes.json();
    assert.ok(ctx.openDrives.some((d) => d.id === driveA.id));

    // 7. Cross-college isolation: Officer A CANNOT access College B, Officer B CANNOT mutate Drive A
    assert.equal((await officerA.client.send("GET", `/api/officer/overview?institutionId=${instB.id}`)).status, 403);
    assert.equal((await officerA.client.send("GET", `/api/officer/drives?institutionId=${instB.id}`)).status, 403);
    assert.equal((await officerA.client.send("GET", `/api/officer/students?institutionId=${instB.id}`)).status, 403);
    assert.equal((await officerA.client.send("GET", `/api/officer/reports?institutionId=${instB.id}`)).status, 403);
    assert.equal(
      (await officerA.client.send("PATCH", `/api/officer/memberships/${studentBMem.id}`, { status: "revoked" })).status,
      403,
    );
    assert.equal(
      (await officerB.client.send("PUT", `/api/officer/drives/${driveA.id}`, {
        companyName: "Hijack", role: "Bad", status: "closed",
      })).status,
      403,
    );
    assert.equal((await officerB.client.send("DELETE", `/api/officer/drives/${driveA.id}`)).status, 403);

    // 8. Private applications & documents cannot be read by Officer or Admin
    assert.equal((await officerA.client.send("GET", `/api/applications/${studentAApp._id}`)).status, 404);
    assert.equal((await admin.client.send("GET", `/api/applications/${studentAApp._id}`)).status, 404);
    assert.equal((await officerA.client.send("GET", `/api/documents/${privateDocId}/download`)).status, 404);
    assert.equal((await admin.client.send("GET", `/api/documents/${privateDocId}/download`)).status, 404);

    // Admin overview, companies, moderation and audit activity work and leak zero private data
    const adminOverview = await (await admin.client.send("GET", "/api/admin/overview")).json();
    assert.equal(adminOverview.counts.totalInstitutions, 2);
    assert.ok(!JSON.stringify(adminOverview).includes(secretNote));
    const modCheck = await admin.client.send("GET", "/api/companies/moderation");
    assert.equal(modCheck.status, 200);
    const activityJson = await (await admin.client.send("GET", "/api/admin/activity")).json();
    assert.ok(activityJson.items.some((e) => e.action === "admin.bootstrap"));
    assert.ok(!JSON.stringify(activityJson).includes(secretNote));

    // Student A's personal applications & Due now remain intact
    const searchRes = await (await studentA.client.send("GET", "/api/applications?due=now&today=2026-12-23")).json();
    assert.equal(searchRes.counts.dueNow, 1);
    assert.equal(searchRes.items[0].notes, secretNote);

    // 9. Revoked membership takes effect immediately without waiting for JWT expiry
    const revokeOffA = await admin.client.send("PATCH", `/api/admin/memberships/${offAMem.id}`, { status: "revoked" });
    assert.equal(revokeOffA.status, 200);
    assert.equal((await officerA.client.send("GET", `/api/officer/overview?institutionId=${instA.id}`)).status, 403);
    assert.equal((await officerA.client.send("GET", `/api/officer/drives?institutionId=${instA.id}`)).status, 403);

    // Revoked student membership cannot re-request or toggle sharing
    assert.equal(
      (await admin.client.send("PATCH", `/api/admin/memberships/${studentAMem.id}`, { status: "revoked" })).status,
      200,
    );
    assert.equal(
      (await studentA.client.send("PATCH", `/api/campus/memberships/${studentAMem.id}/sharing`, { sharingApproved: false })).status,
      404,
    );
    assert.equal(
      (await studentA.client.send("POST", "/api/campus/memberships/request", { institutionId: instA.id })).status,
      403,
    );
  }
});
