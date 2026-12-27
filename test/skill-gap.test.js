import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { analyzeSkillGaps, extractNormalizedSkills, normalizeSkill } from "../server/skillGap.js";
import { isDue } from "../fields.js";

test("alias normalization merges React.js and React while keeping Java and JavaScript strictly distinct", () => {
  assert.equal(normalizeSkill("React.js"), "react");
  assert.equal(normalizeSkill("ReactJS"), "react");
  assert.equal(normalizeSkill("React"), "react");
  assert.equal(normalizeSkill("Java"), "java");
  assert.equal(normalizeSkill("JavaScript"), "javascript");
  assert.notEqual(normalizeSkill("Java"), normalizeSkill("JavaScript"));

  const jsOnly = extractNormalizedSkills("Required: JavaScript, React.js, React, NodeJS");
  assert.ok(jsOnly.skills.includes("javascript"));
  assert.ok(jsOnly.skills.includes("react"));
  assert.ok(jsOnly.skills.includes("node.js"));
  assert.ok(!jsOnly.skills.includes("java"), "JavaScript must never trigger Java");

  const javaOnly = extractNormalizedSkills("Required: Java, Spring Boot, PostgreSQL");
  assert.ok(javaOnly.skills.includes("java"));
  assert.ok(!javaOnly.skills.includes("javascript"), "Java must never trigger JavaScript");
  assert.ok(javaOnly.skills.includes("spring"));
  assert.ok(javaOnly.skills.includes("postgresql"));

  const report = analyzeSkillGaps({
    profileSkills: ["React.js", "JavaScript"],
    verifiedRecords: [{ skill: "SQL", verified: true }],
    sources: [
      {
        name: "Role A",
        text: "Required:\n- React\n- Java\n- Docker\nNice to have:\n- Redis",
      },
      {
        name: "Role B",
        text: "Required:\n- ReactJS\n- Docker\n- Kubernetes\nOptional:\n- Redis\n- AWS",
      },
    ],
  });

  // React.js in profile covers both React and ReactJS -> NOT in suggested gaps
  assert.ok(!report.suggestedSkills.some((s) => s.skill === "react"));
  assert.ok(report.matchedSkills.some((s) => s.skill === "react"));
  // Java remains a distinct required gap even though JavaScript is in profile
  assert.ok(report.requiredGaps.some((s) => s.skill === "java"));
  // Docker appears in 2 required roles -> ranked above Java (1 required) and Redis (optional)
  assert.equal(report.requiredGaps[0].skill, "docker");
  assert.equal(report.requiredGaps[0].requiredCount, 2);
  // Optional skills separated cleanly
  assert.ok(report.optionalGaps.some((s) => s.skill === "redis" && s.optionalCount === 2));
  assert.ok(report.optionalGaps.some((s) => s.skill === "aws" && s.optionalCount === 1));
  // Verified skills stay separated from self-reported skills
  assert.deepEqual(report.verifiedSkills.map((s) => s.skill), ["sql"]);
  assert.ok(report.selfReportedSkills.some((s) => s.skill === "react"));
  assert.ok(!report.selfReportedSkills.some((s) => s.skill === "sql"));
});

async function skillGapFixture(t) {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "sg_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const server = createServer(createApp(db, crypto.randomUUID() + crypto.randomUUID(), mailbox)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";

  t.after(async () => {
    server.close();
    try {
      await Promise.all(Object.values(db).map((c) => c.drop()));
    } finally {
      await client.close();
    }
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

  return { db, browser };
}

test("skill gap API persists descriptions and weekly plans, isolates owners, updates task progress without rewriting profile or resumes, and preserves Due now", async (t) => {
  const { db, browser } = await skillGapFixture(t);
  const alice = browser();
  const bob = browser();

  assert.equal((await alice.json("GET", "/skill-gap")).status, 401);
  await alice.registerAndVerify("alice@example.org");
  await bob.registerAndVerify("bob@example.org");

  // Save Alice's profile skills (React.js + JavaScript)
  assert.equal((await alice.json("PUT", "/me/profile", {
    name: "Alice",
    skills: ["React.js", "JavaScript"],
  })).status, 200);

  // Add an application to verify Due now stays untouched
  const app = await (await alice.json("POST", "/applications", {
    company: "Orbit",
    role: "Developer",
    stage: "Applied",
    followUp: "2027-01-10",
  })).json();

  // Save two descriptions for Alice
  const d1 = await (await alice.json("POST", "/skill-gap/descriptions", {
    title: "Backend Role 1",
    company: "Nimbus",
    text: "Required:\nReact, Java, Docker\nNice to have:\nRedis",
  })).json();
  const d2 = await (await alice.json("POST", "/skill-gap/descriptions", {
    title: "Backend Role 2",
    company: "Peak",
    text: "Required:\nReactJS, Docker, Kubernetes\nPreferred:\nRedis, AWS",
  })).json();

  // Bob cannot analyze or delete Alice's saved description
  assert.equal((await bob.json("POST", "/skill-gap/analyze", { descriptionIds: [d1.id] })).status, 404);
  assert.equal((await bob.json("DELETE", "/skill-gap/descriptions/" + d1.id)).status, 404);

  // Create a 3-week learning plan from both descriptions
  const planRes = await alice.json("POST", "/skill-gap/plan", {
    descriptionIds: [d1.id, d2.id],
    maxWeeks: 3,
  });
  assert.equal(planRes.status, 201);
  const plan = await planRes.json();
  assert.equal(plan.weeks.length, 3);
  assert.equal(plan.weeks[0].skill, "docker");
  assert.equal(plan.progress.completedTasks, 0);
  assert.equal(plan.progress.percent, 0);

  // Bob cannot update or delete Alice's plan
  const firstTask = plan.weeks[0].tasks[0];
  assert.equal((await bob.json("PATCH", `/skill-gap/plan/${plan.id}/tasks/${firstTask.id}`, { completed: true })).status, 404);
  assert.equal((await bob.json("DELETE", "/skill-gap/plan/" + plan.id)).status, 404);

  // Completing all 3 tasks in week 1 updates progress without changing profile skills or verified records
  let updatedPlan = plan;
  for (const task of plan.weeks[0].tasks) {
    const res = await alice.json("PATCH", `/skill-gap/plan/${plan.id}/tasks/${task.id}`, { completed: true });
    assert.equal(res.status, 200);
    updatedPlan = await res.json();
  }
  assert.equal(updatedPlan.progress.completedTasks, 3);
  assert.equal(updatedPlan.progress.totalTasks, 9);
  assert.equal(updatedPlan.progress.percent, 33);
  assert.equal(updatedPlan.progress.completedWeeks, 1);

  // Verify profile skills, verifiedRecords, documents, and Due now were NOT altered
  const profileAfter = await (await alice.json("GET", "/me/profile")).json();
  assert.deepEqual(profileAfter.profile.skills, ["React.js", "JavaScript"]);
  assert.deepEqual(profileAfter.verifiedRecords, []);
  assert.equal(await db.documents.countDocuments(), 0);
  assert.equal(isDue(app, "2027-01-09"), false);
  assert.equal(isDue(app, "2027-01-10"), true);

  // Delete plan cleanly
  assert.equal((await alice.json("DELETE", "/skill-gap/plan/" + plan.id)).status, 204);
});
