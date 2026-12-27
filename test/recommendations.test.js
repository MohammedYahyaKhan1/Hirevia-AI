import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { localFixtureFeed } from "../server/jobFeed.js";
import { DEFAULT_WEIGHTS, SCORE_LABEL, rankRecommendations, scoreJobRecommendation, validateWeights } from "../server/recommendationEngine.js";
import { isDue } from "../fields.js";

test("recommendation engine computes exact scores, handles missing salary, flags explicit ineligibility, and breaks ties stably", () => {
  const profile = {
    skills: ["React.js", "JavaScript"],
    targetRoles: ["Frontend Developer"],
    experience: "Built two campus placement web apps using React.",
    preferredCities: ["Bengaluru"],
    workMode: "hybrid",
    salaryRange: { min: 500000, max: 900000, currency: "INR" },
    cgpa: 7.5,
    cgpaScale: 10,
    backlogCount: 1,
    graduationYear: 2027,
  };

  // Listing 1: exact match on every factor, no backlog requirement, eligible batch -> 100/100
  const perfect = {
    _id: "a",
    company: "Alpha",
    role: "Frontend Developer",
    skills: ["react", "javascript"],
    location: "Bengaluru",
    workMode: "hybrid",
    salary: { min: 500000, max: 800000, currency: "INR" },
    eligibility: "2026–2027 batch, CGPA 7.0+",
  };
  const s1 = scoreJobRecommendation(profile, perfect, DEFAULT_WEIGHTS);
  assert.equal(s1.totalScore, 100);
  assert.equal(s1.eligibility.status, "eligible");
  assert.equal(s1.unknownFields.length, 0);
  assert.match(s1.scoreLabel, /not a hiring probability/i);

  // Listing 2: missing salary -> unknownFields includes listing.salary, exact score 90
  const noSalary = { ...perfect, _id: "b", company: "Beta", salary: null };
  const s2 = scoreJobRecommendation(profile, noSalary, DEFAULT_WEIGHTS);
  assert.equal(s2.totalScore, 90);
  assert.ok(s2.unknownFields.includes("listing.salary"));
  assert.equal(s2.breakdown.salary.status, "unknown");

  // Listing 3: explicit ineligibility (no active backlogs, profile has 1)
  const ineligible = {
    ...perfect,
    _id: "c",
    company: "Gamma",
    eligibility: "No active backlogs, CGPA 8.0+, 2025 batch",
  };
  const s3 = scoreJobRecommendation(profile, ineligible, DEFAULT_WEIGHTS);
  assert.equal(s3.eligibility.status, "ineligible");
  assert.ok(s3.unmetCriteria.some((u) => /backlog/i.test(u)));
  assert.ok(s3.unmetCriteria.some((u) => /CGPA 8/i.test(u)));
  assert.ok(s3.unmetCriteria.some((u) => /2025/i.test(u)));

  // Stable tie-breaking: identical scores sort by company asc, role asc, id asc
  const tieZ = { ...perfect, _id: "2", company: "Zeta" };
  const tieA = { ...perfect, _id: "1", company: "Acme" };
  const ranked = rankRecommendations(profile, [ineligible, tieZ, noSalary, tieA], DEFAULT_WEIGHTS);
  assert.deepEqual(ranked.map((r) => r.listing.company), ["Acme", "Zeta", "Beta", "Gamma"]);

  // Weight validation requires sum === 100
  assert.ok(validateWeights({ ...DEFAULT_WEIGHTS, skills: 40 }).error);
  assert.equal(validateWeights({ skills: 40, role: 20, experience: 10, location: 10, workMode: 10, salary: 10 }).value.skills, 40);
});

test("recommendations API excludes expired jobs, reacts to changed preferences/weights, isolates dismisses, and preserves Due now", async (t) => {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "rec_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const fixtures = [
    {
      externalId: "R-1",
      company: "Nimbus",
      role: "Frontend Developer",
      skills: ["React", "JavaScript"],
      location: "Bengaluru",
      workMode: "hybrid",
      salary: { min: 500000, max: 800000, currency: "INR" },
      eligibility: "2027 batch, CGPA 7.0+",
      expiresAt: "2028-06-01T00:00:00Z",
    },
    {
      externalId: "R-2",
      company: "Kestrel",
      role: "Backend Engineer",
      skills: ["Java", "Spring"],
      location: "Pune",
      workMode: "onsite",
      salary: null,
      eligibility: "No active backlogs",
      expiresAt: "2028-06-01T00:00:00Z",
    },
    {
      externalId: "R-EXP",
      company: "ExpiredCo",
      role: "Frontend Developer",
      skills: ["React"],
      location: "Bengaluru",
      workMode: "remote",
      expiresAt: "2024-01-01T00:00:00Z",
    },
  ];
  const server = createServer(
    createApp(db, crypto.randomUUID() + crypto.randomUUID(), mailbox, null, "ab".repeat(32), null, {
      jobFeed: localFixtureFeed(fixtures),
    }),
  ).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  t.after(async () => {
    server.close();
    try { await Promise.all(Object.values(db).map((c) => c.drop())); }
    finally { await client.close(); }
  });

  function browser() {
    let cookie = "";
    const json = async (method, p, body) => {
      const res = await fetch(base + p, {
        method,
        headers: { "Content-Type": "application/json", cookie, "X-Shortlane": "1" },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const sc = res.headers.getSetCookie?.() || [];
      if (sc.length) cookie = sc.map((c) => c.split(";")[0]).join("; ");
      return res;
    };
    const registerAndVerify = async (email) => {
      assert.equal((await json("POST", "/auth/register", { email, password: "test-password-1" })).status, 201);
      const code = mailbox.messages.filter((m) => m.to === email).at(-1).code;
      assert.equal((await json("POST", "/auth/verify-email", { code })).status, 200);
    };
    return { json, registerAndVerify };
  }

  const alice = browser();
  const bob = browser();
  assert.equal((await alice.json("GET", "/recommendations")).status, 401);
  await alice.registerAndVerify("alice@example.org");
  await bob.registerAndVerify("bob@example.org");
  await alice.json("POST", "/jobs/import");

  // Preserve Due now
  const app = await (await alice.json("POST", "/applications", {
    company: "TrackMe", role: "Dev", stage: "Applied", followUp: "2027-01-10",
  })).json();

  // Set Alice's profile preferring Frontend / React / Bengaluru / hybrid / 2027 / CGPA 8
  await alice.json("PUT", "/me/profile", {
    name: "Alice",
    skills: ["React.js", "JavaScript"],
    targetRoles: ["Frontend Developer"],
    preferredCities: ["Bengaluru"],
    workMode: "hybrid",
    salaryRange: { min: 500000, max: 900000, currency: "INR" },
    cgpa: 8,
    cgpaScale: 10,
    backlogCount: 0,
    graduationYear: 2027,
  });

  const rec1 = await (await alice.json("GET", "/recommendations")).json();
  assert.equal(rec1.scoreLabel, SCORE_LABEL);
  // Expired listing excluded
  assert.equal(rec1.items.length, 2);
  assert.ok(!rec1.items.some((i) => i.company === "ExpiredCo"));
  assert.equal(rec1.items[0].company, "Nimbus");

  // Reject invalid weights (sum != 100)
  assert.equal((await alice.json("PUT", "/recommendations/weights", {
    skills: 50, role: 20, experience: 15, location: 10, workMode: 10, salary: 10,
  })).status, 400);

  // Update Alice's preferences to Backend / Java / Pune -> Kestrel rises above Nimbus
  await alice.json("PUT", "/me/profile", {
    name: "Alice",
    skills: ["Java", "Spring"],
    targetRoles: ["Backend Engineer"],
    preferredCities: ["Pune"],
    workMode: "onsite",
    salaryRange: { min: 500000, max: 900000, currency: "INR" },
    cgpa: 8,
    cgpaScale: 10,
    backlogCount: 0,
    graduationYear: 2027,
  });
  const rec2 = await (await alice.json("GET", "/recommendations")).json();
  assert.equal(rec2.items[0].company, "Kestrel");

  // Dismiss affects Alice only, never Bob
  const kestrelId = rec2.items[0].listingId;
  assert.equal((await alice.json("POST", `/recommendations/${kestrelId}/dismiss`)).status, 200);
  assert.equal((await (await alice.json("GET", "/recommendations")).json()).items.length, 1);
  assert.equal((await (await bob.json("GET", "/recommendations")).json()).items.length, 2);

  // Restore dismissed listing
  assert.equal((await alice.json("DELETE", `/recommendations/${kestrelId}/dismiss`)).status, 204);
  assert.equal((await (await alice.json("GET", "/recommendations")).json()).items.length, 2);

  assert.equal(isDue(app, "2027-01-09"), false);
  assert.equal(isDue(app, "2027-01-10"), true);
});
