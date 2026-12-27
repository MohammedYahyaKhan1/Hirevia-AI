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

test("campus recruitment drives: lifecycle, double submission, changed criteria, late apply, withdrawal, cross-college isolation and private tracker edits", async (t) => {
  const storageDir = await mkdtemp(path.join(tmpdir(), "shortlane-drives-"));
  const storage = localPrivateStorage(storageDir);
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "drives_" + Date.now() + "_" + Math.floor(Math.random() * 1e6) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const app = createApp(
    db,
    "test-jwt-secret-with-at-least-32-characters-drives",
    mailbox,
    null,
    "ef".repeat(32),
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
    async function send(method, p, body) {
      const cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
      const res = await fetch(baseUrl + p, {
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
    async function registerVerified(email) {
      assert.equal((await send("POST", "/api/auth/register", { email, password: "strong-password-123" })).status, 201);
      const code = mailbox.messages.filter((m) => m.to === email).at(-1).code;
      assert.equal((await send("POST", "/api/auth/verify-email", { code })).status, 200);
      return (await (await send("GET", "/api/auth/me")).json()).id;
    }
    return { send, registerVerified };
  }

  async function seedResume(ownerId, label) {
    const docId = new ObjectId();
    const key = crypto.randomUUID();
    const pdfBytes = Buffer.from("%PDF-1.4\n%test resume for " + label + "\n%%EOF");
    await storage.put(key, pdfBytes);
    await db.documents.insertOne({
      _id: docId,
      ownerId: new ObjectId(ownerId),
      type: "resume",
      familyId: new ObjectId(),
      label,
      version: 1,
      immutable: true,
      originalName: label + ".pdf",
      mimeType: "application/pdf",
      size: pdfBytes.length,
      sha256: "fakehash-" + docId,
      storageKey: key,
      createdAt: new Date(),
    });
    return String(docId);
  }

  const admin = browser();
  const officer = browser();
  const student1 = browser();
  const student2 = browser();
  const otherCollegeStudent = browser();

  await admin.registerVerified("admin@drives.test");
  await officer.registerVerified("officer@drives.test");
  const s1Id = await student1.registerVerified("stu1@drives.test");
  const s2Id = await student2.registerVerified("stu2@drives.test");
  const otherId = await otherCollegeStudent.registerVerified("other@college-b.test");

  await bootstrapAdmin(db, "admin@drives.test", "admin@drives.test");
  const instA = await (await admin.send("POST", "/api/admin/institutions", { name: "Campus A" })).json();
  const instB = await (await admin.send("POST", "/api/admin/institutions", { name: "Campus B" })).json();
  await admin.send("POST", "/api/admin/memberships", { email: "officer@drives.test", role: "officer", status: "active", institutionId: instA.id });
  const m1 = await (await admin.send("POST", "/api/admin/memberships", { email: "stu1@drives.test", role: "student", status: "active", institutionId: instA.id })).json();
  const m2 = await (await admin.send("POST", "/api/admin/memberships", { email: "stu2@drives.test", role: "student", status: "active", institutionId: instA.id })).json();
  await admin.send("POST", "/api/admin/memberships", { email: "other@college-b.test", role: "student", status: "active", institutionId: instB.id });

  // Verify student 1 & student 2 at 7.8/10, 0 backlogs, IT, 2027
  for (const m of [m1, m2]) {
    assert.equal(
      (await officer.send("PUT", `/api/officer/memberships/${m.id}/verified-academic`, {
        cgpa: 7.8, cgpaScale: 10, backlogCount: 0, branch: "IT", graduationYear: 2027, qualification: "B.Tech",
      })).status,
      200,
    );
  }
  const resume1 = await seedResume(s1Id, "S1-Resume");
  const resume2 = await seedResume(s2Id, "S2-Resume");
  const resumeOther = await seedResume(otherId, "Other-Resume");

  // 1. Draft -> publish workflow
  const futureDeadline = new Date(Date.now() + 7 * 86400000).toISOString();
  const drive = await (await officer.send("POST", "/api/officer/drives", {
    institutionId: instA.id,
    companyName: "Nimbus Tech",
    role: "SDE Intern",
    ctcInr: 1200000,
    rounds: ["Online Assessment", "Technical Round", "HR Round"],
    deadline: futureDeadline,
    status: "draft",
  })).json();
  assert.equal(drive.status, "draft");
  assert.deepEqual(drive.rounds, ["Online Assessment", "Technical Round", "HR Round"]);

  // Save initial eligibility rule v1 (min 7.5/10)
  assert.equal(
    (await officer.send("PUT", `/api/officer/drives/${drive.id}/eligibility`, {
      rule: { minCgpa: 7.5, cgpaScale: 10, maxBacklogs: 2, branches: ["CSE", "IT"], graduationYears: [2027] },
      note: "v1 cutoff",
    })).status,
    200,
  );

  // Applying to draft drive is rejected
  assert.equal(
    (await student1.send("POST", `/api/campus/drives/${drive.id}/apply`, { resumeDocumentId: resume1, consentToShareResume: true })).status,
    409,
  );

  // Publish drive (draft -> open)
  const pubRes = await officer.send("POST", `/api/officer/drives/${drive.id}/transition`, { action: "publish" });
  assert.equal(pubRes.status, 200);
  assert.equal((await pubRes.json()).status, "open");
  // Cannot publish again
  assert.equal((await officer.send("POST", `/api/officer/drives/${drive.id}/transition`, { action: "publish" })).status, 409);

  // 2. User from another college cannot apply -> 403
  assert.equal(
    (await otherCollegeStudent.send("POST", `/api/campus/drives/${drive.id}/apply`, {
      resumeDocumentId: resumeOther, consentToShareResume: true,
    })).status,
    403,
  );

  // Missing consent rejected -> 400
  assert.equal(
    (await student1.send("POST", `/api/campus/drives/${drive.id}/apply`, {
      resumeDocumentId: resume1, consentToShareResume: false,
    })).status,
    400,
  );

  const overview = async student => (await student.send("GET","/api/applications/dashboard")).json();
  const before = await overview(student1);
  const { dashboardLists } = await import("../src/dashboard.js");
  assert.ok(dashboardLists(before,new Date())[3].some(t=>t.app.driveId===drive.id));
  assert.ok(!(await overview(otherCollegeStudent)).deadlines.some(d=>d._id===drive.id));
  // 3. Double submission (concurrent race) -> exactly one succeeds, one returns 409, only 1 tracker entry created
  const race = await Promise.all([
    student1.send("POST", `/api/campus/drives/${drive.id}/apply`, { resumeDocumentId: resume1, consentToShareResume: true }),
    student1.send("POST", `/api/campus/drives/${drive.id}/apply`, { resumeDocumentId: resume1, consentToShareResume: true }),
  ]);
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
  assert.equal(await db.driveApplications.countDocuments({ driveId: new ObjectId(drive.id), studentId: new ObjectId(s1Id) }), 1);
  assert.equal(await db.applications.countDocuments({ ownerId: new ObjectId(s1Id), campusDriveId: new ObjectId(drive.id) }), 1);

  const s1MyApps = await (await student1.send("GET", "/api/campus/my-applications")).json();
  assert.equal(s1MyApps.items.length, 1);
  assert.equal(s1MyApps.items[0].decisionSnapshot.ruleVersion, 1);
  assert.equal(s1MyApps.items[0].decisionSnapshot.status, "eligible");
  const trackerId = s1MyApps.items[0].trackerApplicationId;
  assert.ok(trackerId);
  const registered = await overview(student1);
  assert.equal(registered.items.find(a=>a._id===trackerId).campus.status,"Registered");
  assert.ok(!registered.deadlines.some(d=>d._id===drive.id));
  assert.ok(!dashboardLists(registered,new Date())[3].some(t=>t.app._id===trackerId));

  // Student edits private linked tracker entry (with Due now follow-up & secret note)
  const trackerDoc = await (await student1.send("GET", `/api/applications/${trackerId}`)).json();
  const secretEdit = "SECRET_PRIVATE_COUNTER_OFFER_NOTE";
  assert.equal(
    (await student1.send("PUT", `/api/applications/${trackerId}`, {
      company: trackerDoc.company,
      role: trackerDoc.role,
      stage: "Offer",
      followUp: "2020-01-01",
      notes: secretEdit,
      version: trackerDoc.version,
    })).status,
    200,
  );

  // Officer sees applicant snapshot & can download consented resume, but ZERO private tracker edits
  const offAppsRes = await officer.send("GET", `/api/officer/drives/${drive.id}/applications`);
  assert.equal(offAppsRes.status, 200);
  const offApps = await offAppsRes.json();
  assert.equal(offApps.counts.submitted, 1);
  assert.ok(!JSON.stringify(offApps).includes(secretEdit));
  assert.ok(!JSON.stringify(offApps).includes(trackerId));
  assert.equal(offApps.items[0].decisionSnapshot.ruleVersion, 1);
  assert.equal(offApps.items[0].canDownloadResume, true);
  const dlRes = await officer.send("GET", `/api/officer/drive-applications/${offApps.items[0].id}/resume`);
  assert.equal(dlRes.status, 200);
  const dlText = await dlRes.text();
  assert.ok(dlText.includes("S1-Resume"));

  // 4. Changed criteria: officer raises cutoff to 8.5/10 (v2) -> student 2 (7.8/10) is now blocked!
  assert.equal(
    (await officer.send("PUT", `/api/officer/drives/${drive.id}/eligibility`, {
      rule: { minCgpa: 8.5, cgpaScale: 10, maxBacklogs: 2, branches: ["CSE", "IT"], graduationYears: [2027] },
      note: "Raised cutoff",
    })).status,
    200,
  );
  const s2Blocked = await student2.send("POST", `/api/campus/drives/${drive.id}/apply`, {
    resumeDocumentId: resume2, consentToShareResume: true,
  });
  assert.equal(s2Blocked.status, 409);
  assert.equal((await s2Blocked.json()).code, "NOT_ELIGIBLE");

  // 5. Late application: drive with past deadline rejects apply
  const pastDrive = await (await officer.send("POST", "/api/officer/drives", {
    institutionId: instA.id,
    companyName: "PastCo",
    role: "Intern",
    deadline: new Date(Date.now() - 3600000).toISOString(),
    status: "open",
  })).json();
  const lateRes = await student2.send("POST", `/api/campus/drives/${pastDrive.id}/apply`, {
    resumeDocumentId: resume2, consentToShareResume: true,
  });
  assert.equal(lateRes.status, 409);
  assert.equal((await lateRes.json()).code, "DEADLINE_PASSED");

  // 6. Withdrawn application: status updates, officer resume download revoked, reapply rejected, private tracker kept
  const wdRes = await student1.send("POST", `/api/campus/drives/${drive.id}/withdraw`);
  assert.equal(wdRes.status, 200);
  assert.equal((await wdRes.json()).status, "withdrawn");
  assert.equal((await officer.send("GET", `/api/officer/drive-applications/${offApps.items[0].id}/resume`)).status, 403);
  assert.equal((await overview(student1)).items.find(a=>a._id===trackerId).campus.status,"Withdrawn");
  const reapply = await student1.send("POST", `/api/campus/drives/${drive.id}/apply`, {
    resumeDocumentId: resume1, consentToShareResume: true,
  });
  assert.equal(reapply.status, 409);
  assert.equal((await reapply.json()).code, "APPLICATION_WITHDRAWN");

  // Student 1's private tracker entry and Due now count remain intact
  const dueCheck = await (await student1.send("GET", "/api/applications?due=now&today=2026-12-23")).json();
  assert.equal(dueCheck.counts.dueNow, 1);
  assert.equal(dueCheck.items[0].notes, secretEdit);

  // 7. Close -> archive lifecycle; archived drives are read-only
  assert.equal((await officer.send("POST", `/api/officer/drives/${drive.id}/transition`, { action: "close" })).status, 200);
  assert.equal((await officer.send("POST", `/api/officer/drives/${drive.id}/transition`, { action: "archive" })).status, 200);
  assert.equal((await officer.send("POST", `/api/officer/drives/${drive.id}/transition`, { action: "reopen" })).status, 409);
  assert.equal((await officer.send("DELETE", `/api/officer/drives/${drive.id}`)).status, 409);
});
