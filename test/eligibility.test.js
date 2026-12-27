import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { createApp } from "../server/app.js";
import { collections, ensureIndexes } from "../server/auth.js";
import { fakeMailbox } from "../server/mail.js";
import { bootstrapAdmin } from "../server/bootstrap-admin.js";
import {
  evaluateEligibilityRule,
  extractStudentAcademicData,
  validateEligibilityRule,
} from "../server/eligibilityEngine.js";

const ACCEPTANCE_RULE = {
  minCgpa: 7.5,
  cgpaScale: 10,
  maxBacklogs: 2,
  branches: ["CSE", "IT", "ECE"],
  graduationYears: [2027],
  qualifications: [],
};

test("eligibility engine handles acceptance cases: 7.5/2 passes, 7.49, 3 backlogs, missing CGPA, incompatible scales, unverified records, and qualification", () => {
  const { value: rule, error } = validateEligibilityRule(ACCEPTANCE_RULE);
  assert.equal(error, undefined);

  // 1. Verified IT student at 7.5/10 with 2 backlogs, year 2027 -> ELIGIBLE
  const pass = evaluateEligibilityRule(rule, {
    verified: { cgpa: 7.5, cgpaScale: 10, backlogCount: 2, branch: "IT", graduationYear: 2027 },
    selfReported: {},
  });
  assert.equal(pass.status, "eligible");
  assert.equal(pass.reasons.length, 0);
  assert.equal(pass.criteria.find((c) => c.criterion === "cgpa").source, "verified");
  assert.equal(pass.criteria.find((c) => c.criterion === "backlogs").source, "verified");

  // 2. 7.49/10 -> INELIGIBLE
  const lowCgpa = evaluateEligibilityRule(rule, {
    verified: { cgpa: 7.49, cgpaScale: 10, backlogCount: 2, branch: "IT", graduationYear: 2027 },
    selfReported: {},
  });
  assert.equal(lowCgpa.status, "ineligible");
  assert.equal(lowCgpa.criteria.find((c) => c.criterion === "cgpa").status, "ineligible");

  // 3. 3 backlogs -> INELIGIBLE
  const highBacklogs = evaluateEligibilityRule(rule, {
    verified: { cgpa: 8.2, cgpaScale: 10, backlogCount: 3, branch: "CSE", graduationYear: 2027 },
    selfReported: {},
  });
  assert.equal(highBacklogs.status, "ineligible");
  assert.equal(highBacklogs.criteria.find((c) => c.criterion === "backlogs").status, "ineligible");

  // 4. Missing CGPA -> NEEDS VERIFICATION
  const missingCgpa = evaluateEligibilityRule(rule, {
    verified: { cgpa: null, cgpaScale: 10, backlogCount: 0, branch: "ECE", graduationYear: 2027 },
    selfReported: { cgpa: null, cgpaScale: 10 },
  });
  assert.equal(missingCgpa.status, "needs_verification");
  const cgpaMissingCrit = missingCgpa.criteria.find((c) => c.criterion === "cgpa");
  assert.equal(cgpaMissingCrit.status, "needs_verification");
  assert.equal(cgpaMissingCrit.source, "missing");

  // 5. Incompatible scales (3.5/4 and 80/100 vs /10) -> NEEDS VERIFICATION (no silent conversion)
  for (const [cgpa, cgpaScale] of [[3.5, 4], [80, 100]]) {
    const incompat = evaluateEligibilityRule(rule, {
      verified: { cgpa, cgpaScale, backlogCount: 0, branch: "IT", graduationYear: 2027 },
      selfReported: {},
    });
    assert.equal(incompat.status, "needs_verification");
    assert.match(incompat.criteria.find((c) => c.criterion === "cgpa").reason, /incompatible/i);
  }

  // 6. Unverified (self-reported only) passing student -> NEEDS VERIFICATION
  const unverifiedPass = evaluateEligibilityRule(rule, {
    verified: {},
    selfReported: { cgpa: 8.8, cgpaScale: 10, backlogCount: 0, branch: "IT", graduationYear: 2027 },
  });
  assert.equal(unverifiedPass.status, "needs_verification");
  assert.equal(unverifiedPass.criteria.find((c) => c.criterion === "cgpa").source, "self_reported");
  assert.match(unverifiedPass.criteria.find((c) => c.criterion === "cgpa").reason, /verification/i);

  // 7. Unverified clearly failing student (7.49/10 same scale) -> INELIGIBLE
  const unverifiedFail = evaluateEligibilityRule(rule, {
    verified: {},
    selfReported: { cgpa: 7.49, cgpaScale: 10, backlogCount: 0, branch: "IT", graduationYear: 2027 },
  });
  assert.equal(unverifiedFail.status, "ineligible");
  assert.equal(unverifiedFail.criteria.find((c) => c.criterion === "cgpa").source, "self_reported");

  // 8. Qualification matching (normalized dots/case)
  const qualRule = validateEligibilityRule({ ...ACCEPTANCE_RULE, qualifications: ["B.Tech", "MCA"] }).value;
  assert.equal(
    evaluateEligibilityRule(qualRule, {
      verified: { cgpa: 7.5, cgpaScale: 10, backlogCount: 0, branch: "IT", graduationYear: 2027, qualification: "BTech" },
      selfReported: {},
    }).status,
    "eligible",
  );
  assert.equal(
    evaluateEligibilityRule(qualRule, {
      verified: { cgpa: 7.5, cgpaScale: 10, backlogCount: 0, branch: "IT", graduationYear: 2027, qualification: "BCA" },
      selfReported: {},
    }).status,
    "ineligible",
  );

  // 9. extractStudentAcademicData separates legacy verifiedRecords from self-reported profile
  const extracted = extractStudentAcademicData(
    {
      profile: { cgpa: 8.0, cgpaScale: 10, backlogCount: 0, branch: "IT", graduationYear: 2027 },
      verifiedRecords: [{ label: "CGPA", value: 7.4, scale: 10 }],
    },
    null,
  );
  assert.equal(extracted.verified.cgpa, 7.4);
  assert.equal(extracted.selfReported.cgpa, 8.0);
  // Verified 7.4 takes precedence over self-reported 8.0
  assert.equal(evaluateEligibilityRule(rule, extracted).status, "ineligible");
});

test("eligibility API: rule versions, preview, officer verification, student explanation, permissions and Due now", async (t) => {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "elig_" + Date.now() + "_" + Math.floor(Math.random() * 1e6) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const app = createApp(db, "test-jwt-secret-with-at-least-32-characters-elig", mailbox, null, "cd".repeat(32), null);
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections?.();
    server.close();
    try { await Promise.all(Object.values(db).map((c) => c.drop())); }
    finally { await client.close(); }
  });

  function browser() {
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
    async function registerVerified(email) {
      assert.equal((await send("POST", "/api/auth/register", { email, password: "strong-password-123" })).status, 201);
      const code = mailbox.messages.filter((m) => m.to === email).at(-1).code;
      assert.equal((await send("POST", "/api/auth/verify-email", { code })).status, 200);
    }
    return { send, registerVerified };
  }

  const admin = browser();
  const officerA = browser();
  const officerB = browser();
  const student = browser();

  await admin.registerVerified("admin@elig.test");
  await officerA.registerVerified("off-a@elig.test");
  await officerB.registerVerified("off-b@elig.test");
  await student.registerVerified("stu@elig.test");

  await bootstrapAdmin(db, "admin@elig.test", "admin@elig.test");
  const instA = await (await admin.send("POST", "/api/admin/institutions", { name: "College A" })).json();
  const instB = await (await admin.send("POST", "/api/admin/institutions", { name: "College B" })).json();
  await admin.send("POST", "/api/admin/memberships", { email: "off-a@elig.test", role: "officer", status: "active", institutionId: instA.id });
  await admin.send("POST", "/api/admin/memberships", { email: "off-b@elig.test", role: "officer", status: "active", institutionId: instB.id });
  const stuMem = await (await admin.send("POST", "/api/admin/memberships", { email: "stu@elig.test", role: "student", status: "active", institutionId: instA.id })).json();

  // Student saves self-reported profile & creates private application with Due now date
  await student.send("PUT", "/api/me/profile", {
    name: "Priya", branch: "IT", graduationYear: 2027, cgpa: 7.5, cgpaScale: 10, backlogCount: 2,
  });
  await student.send("PATCH", `/api/campus/memberships/${stuMem.id}/sharing`, { sharingApproved: true });
  assert.equal((await student.send("POST", "/api/applications", {
    company: "PrivateCo", role: "Intern", stage: "Applied", followUp: "2020-01-01",
  })).status, 201);

  // Officer A creates open drive and draft drive
  const drive = await (await officerA.send("POST", "/api/officer/drives", {
    institutionId: instA.id, companyName: "Nimbus", role: "SDE", status: "open",
  })).json();
  const draftDrive = await (await officerA.send("POST", "/api/officer/drives", {
    institutionId: instA.id, companyName: "DraftCo", role: "QA", status: "draft",
  })).json();

  // Preview unsaved rule -> student is unverified so needs_verification, no version saved
  const prevRes = await officerA.send("POST", `/api/officer/drives/${drive.id}/eligibility/preview`, {
    rule: ACCEPTANCE_RULE,
  });
  assert.equal(prevRes.status, 200);
  const prev = await prevRes.json();
  assert.equal(prev.counts.needs_verification, 1);
  assert.equal(await db.eligibilityRuleVersions.countDocuments({ driveId: { $exists: true } }), 0);

  // Save rule v1 and v2 -> immutable version history kept
  const v1Res = await officerA.send("PUT", `/api/officer/drives/${drive.id}/eligibility`, {
    rule: ACCEPTANCE_RULE, note: "Initial cutoff",
  });
  assert.equal(v1Res.status, 200);
  assert.equal((await v1Res.json()).version, 1);

  const v2Res = await officerA.send("PUT", `/api/officer/drives/${drive.id}/eligibility`, {
    rule: { ...ACCEPTANCE_RULE, minCgpa: 7.5 }, note: "Confirmed cutoff",
  });
  assert.equal(v2Res.status, 200);
  assert.equal((await v2Res.json()).version, 2);

  // Cross-college officer and student denied from modifying rules or verified records
  assert.equal((await officerB.send("PUT", `/api/officer/drives/${drive.id}/eligibility`, { rule: ACCEPTANCE_RULE })).status, 403);
  assert.equal((await officerB.send("PUT", `/api/officer/memberships/${stuMem.id}/verified-academic`, { cgpa: 9, cgpaScale: 10 })).status, 403);
  assert.equal((await student.send("PUT", `/api/officer/memberships/${stuMem.id}/verified-academic`, { cgpa: 9, cgpaScale: 10 })).status, 403);

  // Draft drive hidden from student
  assert.equal((await student.send("GET", `/api/campus/drives/${draftDrive.id}/eligibility`)).status, 404);

  // Before verification, student sees needs_verification
  const beforeVer = await (await student.send("GET", `/api/campus/drives/${drive.id}/eligibility`)).json();
  assert.equal(beforeVer.status, "needs_verification");
  assert.equal(beforeVer.ruleVersion, 2);

  // Officer A verifies student academic record (IT, 7.5/10, 2 backlogs, 2027)
  const verRes = await officerA.send("PUT", `/api/officer/memberships/${stuMem.id}/verified-academic`, {
    cgpa: 7.5, cgpaScale: 10, backlogCount: 2, branch: "IT", graduationYear: 2027, qualification: "B.Tech",
  });
  assert.equal(verRes.status, 200);

  // Now student sees eligible with verified sources
  const afterVer = await (await student.send("GET", `/api/campus/drives/${drive.id}/eligibility`)).json();
  assert.equal(afterVer.status, "eligible");
  assert.equal(afterVer.criteria.find((c) => c.criterion === "cgpa").source, "verified");
  assert.equal(afterVer.dataSummary.verified.cgpa, 7.5);
  assert.equal(afterVer.dataSummary.selfReported.cgpa, 7.5);

  // Officer GET shows version history [2, 1] and 1 eligible student
  const offElig = await (await officerA.send("GET", `/api/officer/drives/${drive.id}/eligibility`)).json();
  assert.deepEqual(offElig.versions.map((v) => v.version), [2, 1]);
  assert.equal(offElig.counts.eligible, 1);

  // Due now remains preserved
  const appsSearch = await (await student.send("GET", "/api/applications?due=now&today=2026-12-23")).json();
  assert.equal(appsSearch.counts.dueNow, 1);
});
