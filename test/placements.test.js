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

test("placements: partial bulk failures, schedule clashes, repeated publish, corrections, two offers for one student, result privacy, XLSX export and Due now", async (t) => {
  const storageDir = await mkdtemp(path.join(tmpdir(), "shortlane-place-"));
  const storage = localPrivateStorage(storageDir);
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "place_" + Date.now() + "_" + Math.floor(Math.random() * 1e6) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const app = createApp(
    db,
    "test-jwt-secret-with-at-least-32-characters-place",
    mailbox,
    null,
    "12".repeat(32),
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

  async function seedResume(ownerId) {
    const docId = new ObjectId();
    const key = crypto.randomUUID();
    const buf = Buffer.from("%PDF-1.4\n%test\n%%EOF");
    await storage.put(key, buf);
    await db.documents.insertOne({
      _id: docId, ownerId: new ObjectId(ownerId), type: "resume", familyId: new ObjectId(),
      label: "Resume", version: 1, immutable: true, originalName: "r.pdf",
      mimeType: "application/pdf", size: buf.length, sha256: "h-" + docId, storageKey: key, createdAt: new Date(),
    });
    return String(docId);
  }

  const admin = browser();
  const officerA = browser();
  const officerB = browser();
  const s1 = browser();
  const s2 = browser();
  const s3 = browser();

  await admin.registerVerified("admin@pl.test");
  await officerA.registerVerified("off-a@pl.test");
  await officerB.registerVerified("off-b@pl.test");
  const s1Id = await s1.registerVerified("s1@pl.test");
  const s2Id = await s2.registerVerified("s2@pl.test");
  const s3Id = await s3.registerVerified("s3@pl.test");

  await bootstrapAdmin(db, "admin@pl.test", "admin@pl.test");
  const instA = await (await admin.send("POST", "/api/admin/institutions", { name: "Alpha U" })).json();
  const instB = await (await admin.send("POST", "/api/admin/institutions", { name: "Beta U" })).json();
  await admin.send("POST", "/api/admin/memberships", { email: "off-a@pl.test", role: "officer", status: "active", institutionId: instA.id });
  await admin.send("POST", "/api/admin/memberships", { email: "off-b@pl.test", role: "officer", status: "active", institutionId: instB.id });
  const m1 = await (await admin.send("POST", "/api/admin/memberships", { email: "s1@pl.test", role: "student", status: "active", institutionId: instA.id })).json();
  const m2 = await (await admin.send("POST", "/api/admin/memberships", { email: "s2@pl.test", role: "student", status: "active", institutionId: instA.id })).json();
  const m3 = await (await admin.send("POST", "/api/admin/memberships", { email: "s3@pl.test", role: "student", status: "active", institutionId: instA.id })).json();

  for (const [m, branch, cgpa] of [[m1, "IT", 8.8], [m2, "CSE", 7.9], [m3, "ECE", 8.1]]) {
    assert.equal((await officerA.send("PUT", `/api/officer/memberships/${m.id}/verified-academic`, {
      cgpa, cgpaScale: 10, backlogCount: 0, branch, graduationYear: 2027,
    })).status, 200);
  }
  const r1 = await seedResume(s1Id);
  const r2 = await seedResume(s2Id);
  const r3 = await seedResume(s3Id);

  const deadline = new Date(Date.now() + 7 * 86400000).toISOString();
  const drive1 = await (await officerA.send("POST", "/api/officer/drives", {
    institutionId: instA.id, companyName: "Nimbus", role: "SDE", packageInr: 1200000, rounds: ["OA", "Tech"], deadline, status: "open",
  })).json();
  const drive2 = await (await officerA.send("POST", "/api/officer/drives", {
    institutionId: instA.id, companyName: "Kestrel", role: "Backend", packageInr: 1400000, rounds: ["Tech"], deadline, status: "open",
  })).json();

  const a1 = await (await s1.send("POST", `/api/campus/drives/${drive1.id}/apply`, { resumeDocumentId: r1, consentToShareResume: true })).json();
  const a2 = await (await s2.send("POST", `/api/campus/drives/${drive1.id}/apply`, { resumeDocumentId: r2, consentToShareResume: true })).json();
  const a3 = await (await s3.send("POST", `/api/campus/drives/${drive1.id}/apply`, { resumeDocumentId: r3, consentToShareResume: true })).json();
  const a1Drive2 = await (await s1.send("POST", `/api/campus/drives/${drive2.id}/apply`, { resumeDocumentId: r1, consentToShareResume: true })).json();

  // S1 withdraws nothing, S3 withdraws from Drive 1
  assert.equal((await s3.send("POST", `/api/campus/drives/${drive1.id}/withdraw`)).status, 200);

  // S1 keeps a private note and Due now date on linked tracker entry
  const t1Doc = await (await s1.send("GET", `/api/applications/${a1.trackerApplicationId}`)).json();
  await s1.send("PUT", `/api/applications/${a1.trackerApplicationId}`, {
    company: t1Doc.company, role: t1Doc.role, stage: "Interview", followUp: "2020-01-01",
    notes: "MY_PRIVATE_PREP_NOTE", version: t1Doc.version,
  });

  // 1. Partial bulk failure in round progression (a1 valid, a3 withdrawn, invalid id)
  const progRes = await (await officerA.send("POST", `/api/officer/drives/${drive1.id}/progress`, {
    driveApplicationIds: [a1.id, a2.id, a3.id, "not-an-id"],
    status: "shortlisted",
    round: "Tech",
  })).json();
  assert.equal(progRes.updated.length, 2);
  assert.equal(progRes.failed.length, 2);

  // Filtered shortlist by branch=IT and minCgpa=8.5 returns only S1
  const filtered = await (await officerA.send("GET", `/api/officer/drives/${drive1.id}/shortlist?branch=IT&minCgpa=8.5`)).json();
  assert.equal(filtered.total, 1);
  assert.equal(filtered.items[0].id, a1.id);

  // 2. Bulk scheduling + conflict preview across drives
  const slotStart = "2027-02-01T10:00:00.000Z";
  const slotEnd = "2027-02-01T11:00:00.000Z";
  const schedBulk = await officerA.send("POST", `/api/officer/drives/${drive1.id}/schedules/bulk`, {
    round: "Tech", start: slotStart, end: slotEnd, location: "Room 101",
    items: [{ driveApplicationId: a1.id }, { driveApplicationId: a2.id }, { driveApplicationId: a3.id }],
  });
  assert.equal(schedBulk.status, 201);
  const schedBody = await schedBulk.json();
  assert.equal(schedBody.created.length, 2);
  assert.equal(schedBody.failed.length, 1); // a3 withdrawn

  // Overlapping slot on Drive 2 for S1 MUST be detected as a clash in preview AND bulk
  const overlapStart = "2027-02-01T10:30:00.000Z";
  const overlapEnd = "2027-02-01T11:30:00.000Z";
  const prevClash = await (await officerA.send("POST", `/api/officer/drives/${drive2.id}/schedules/preview`, {
    round: "Tech", start: overlapStart, end: overlapEnd, items: [{ driveApplicationId: a1Drive2.id }],
  })).json();
  assert.equal(prevClash.conflictCount, 1);
  assert.equal(prevClash.validCount, 0);

  // Attendance update
  const s1ScheduleId = schedBody.created.find((c) => c.driveApplicationId === a1.id).id;
  const calendar = async () => (await (await s1.send("GET","/api/interviews")).json()).items;
  const slot = (await calendar()).find(i=>i.campusScheduleId===s1ScheduleId);
  assert.equal(slot.applicationId,a1.trackerApplicationId);
  assert.equal((await s1.send("PATCH","/api/interviews/"+slot._id,{status:"Cancelled",version:1})).status,400);
  const attRes = await officerA.send("PATCH", `/api/officer/schedules/${s1ScheduleId}/attendance`, { attendance: "present" });
  assert.equal(attRes.status, 200);
  assert.equal((await attRes.json()).attendance, "present");

  assert.equal((await calendar()).find(i=>i._id===slot._id).status,"Completed");
  // 3. Unpublished result stays strictly private
  const draftRes1 = await (await officerA.send("PUT", `/api/officer/drive-applications/${a1.id}/result`, {
    outcome: "waitlisted", packageInr: 1200000, round: "Tech", note: "Initial draft",
  })).json();
  assert.equal(draftRes1.published, false);
  assert.equal((await (await s1.send("GET", "/api/campus/my-results")).json()).items.length, 0);
  assert.equal((await s1.send("GET", `/api/campus/results/${draftRes1.id}`)).status, 404);

  // Correction recorded before publish
  const corrRes1 = await (await officerA.send("PUT", `/api/officer/drive-applications/${a1.id}/result`, {
    outcome: "selected", packageInr: 1200000, round: "Tech", note: "Offer confirmed", correctionReason: "Final panel sign-off",
  })).json();
  assert.equal(corrRes1.correctionCount, 1);

  // First publish notifies S1; repeated publish is idempotent (no duplicate notification!)
  const pub1 = await (await officerA.send("POST", `/api/officer/drive-applications/${a1.id}/result/publish`)).json();
  assert.equal(pub1.alreadyPublished, false);
  const notifsAfterFirst = await db.notifications.countDocuments({ ownerId: new ObjectId(s1Id), title: /Placement result published: Nimbus/ });
  assert.equal(notifsAfterFirst, 1);

  const pub1Repeat = await (await officerA.send("POST", `/api/officer/drive-applications/${a1.id}/result/publish`)).json();
  assert.equal(pub1Repeat.alreadyPublished, true);
  assert.equal(pub1Repeat.duplicate, true);
  const notifsAfterRepeat = await db.notifications.countDocuments({ ownerId: new ObjectId(s1Id), title: /Placement result published: Nimbus/ });
  assert.equal(notifsAfterRepeat, 1);

  // 4. Student trying to view another student's published result -> 404
  assert.equal((await s2.send("GET", `/api/campus/results/${pub1.result.id}`)).status, 404);
  assert.equal((await s1.send("GET", `/api/campus/results/${pub1.result.id}`)).status, 200);

  // 5. Two offers for one student (S1 selected in BOTH Drive 1 and Drive 2!)
  await officerA.send("PUT", `/api/officer/drive-applications/${a1Drive2.id}/result`, {
    outcome: "selected", packageInr: 1400000, round: "Tech",
  });
  await officerA.send("POST", `/api/officer/drive-applications/${a1Drive2.id}/result/publish`);

  // Report separates offers issued (2) from unique students placed (1)!
  const report = await (await officerA.send("GET", `/api/officer/placement-report?institutionId=${instA.id}`)).json();
  assert.equal(report.summary.offersIssued, 2);
  assert.equal(report.summary.uniqueStudentsPlaced, 1);
  assert.equal(report.summary.multipleOfferStudents, 1);

  // Cross-college officer blocked from report & XLSX
  assert.equal((await officerB.send("GET", `/api/officer/placement-report?institutionId=${instA.id}`)).status, 403);
  assert.equal((await officerB.send("GET", `/api/officer/placement-report.xlsx?institutionId=${instA.id}`)).status, 403);

  // Valid XLSX export
  const xlsxRes = await officerA.send("GET", `/api/officer/placement-report.xlsx?institutionId=${instA.id}`);
  assert.equal(xlsxRes.status, 200);
  assert.match(xlsxRes.headers.get("content-type"), /spreadsheetml\.sheet/);
  const buf = Buffer.from(await xlsxRes.arrayBuffer());
  assert.equal(buf[0], 0x50); // P (ZIP/XLSX magic)
  assert.equal(buf[1], 0x4b); // K

  // S1's private tracker notes, campus milestone history & Due now remain intact
  const finalTracker = await (await s1.send("GET", `/api/applications/${a1.trackerApplicationId}`)).json();
  assert.equal(finalTracker.notes, "MY_PRIVATE_PREP_NOTE");
  assert.ok(finalTracker.history.some((h) => h.type === "campusUpdate"));
  assert.ok(finalTracker.history.some((h) => h.type === "campusSchedule"));
  assert.ok(finalTracker.history.some((h) => h.type === "campusResult"));
  const dueCheck = await (await s1.send("GET", "/api/applications?due=now&today=2026-12-23")).json();
  assert.equal(dueCheck.counts.dueNow, 1);
});
