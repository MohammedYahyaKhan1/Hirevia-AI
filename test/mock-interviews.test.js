import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { fakeAiAdapter, validateMockEvaluation, validateMockQuestions } from "../server/aiAdapter.js";
import { computeSessionReport, rubricMean } from "../server/mockInterviews.js";
import { isDue } from "../fields.js";

async function mockFixture(t, aiAdapter = fakeAiAdapter({ mode: "ok" })) {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "mi_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const app = createApp(db, crypto.randomUUID() + crypto.randomUUID(), mailbox, null, "ab".repeat(32), null, {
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

  return { aiAdapter, browser };
}

test("AI validators reject malformed mock interview questions and out-of-range rubric scores", () => {
  assert.equal(validateMockQuestions({ questions: "bad" }, 3).ok, false);
  assert.equal(validateMockQuestions({ questions: ["Too short"] }, 3).ok, false);
  assert.equal(validateMockEvaluation({ rubric: { clarity: 6, relevance: 3, specificity: 3, depth: 3 }, feedback: "ok", sampleAnswer: "ok" }).ok, false);
  assert.equal(validateMockEvaluation({ rubric: { clarity: 4.5, relevance: 3, specificity: 3, depth: 3 }, feedback: "ok", sampleAnswer: "ok" }).ok, false);
  const ok = validateMockEvaluation({
    rubric: { accuracy: 4, clarity: 4, completeness: 3, relevance: 5, specificity: 3, depth: 4 },
    feedback: "<b>Clear</b> explanation.",
    sampleAnswer: "Walk through context, action, and verification.",
    improvements: ["Cite a concrete test."],
  });
  assert.equal(ok.ok, true);
  assert.ok(!ok.value.feedback.includes("<b>"));
  assert.equal(rubricMean(ok.value.rubric), 4);
});

test("mock interviews support mid-session refresh, duplicate submission safety, voice/text fallback, unavailable AI, exact report rubric math, isolation and Due now", async (t) => {
  const ai = fakeAiAdapter({ mode: "ok" });
  const { browser } = await mockFixture(t, ai);
  const alice = browser();
  const bob = browser();

  assert.equal((await alice.json("GET", "/mock-interviews")).status, 401);
  await alice.registerAndVerify("alice@example.org");
  await bob.registerAndVerify("bob@example.org");

  const app = await (await alice.json("POST", "/applications", {
    company: "Nimbus", role: "Backend Engineer", stage: "Applied", followUp: "2027-01-10",
  })).json();

  // Consent required
  assert.equal((await alice.json("POST", "/mock-interviews", {
    interviewType: "technical", company: "Nimbus", role: "Backend Engineer", difficulty: "medium", questionCount: 2, consentExternalAi: false,
  })).status, 400);

  // Start a 2-question technical session
  const startRes = await alice.json("POST", "/mock-interviews", {
    interviewType: "technical",
    company: "Nimbus",
    role: "Backend Engineer",
    difficulty: "medium",
    questionCount: 2,
    consentExternalAi: true,
  });
  assert.equal(startRes.status, 201);
  const session = await startRes.json();
  assert.equal(session.questions.length, 2);
  assert.equal(session.currentIndex, 0);
  assert.equal(session.state, "in_progress");

  // Bob cannot view, answer, or delete Alice's session
  assert.equal((await bob.json("GET", "/mock-interviews/" + session.id)).status, 404);
  assert.equal((await bob.json("POST", `/mock-interviews/${session.id}/questions/0/answer`, { answer: "hijack" })).status, 404);
  assert.equal((await bob.json("DELETE", "/mock-interviews/" + session.id)).status, 404);

  // Answer Q1 with edited voice transcript (simulating text fallback / post-dictation edit) and submissionKey
  const key1 = "sub-q0-key-1";
  const ans1 = "First I reproduce the slow API query, then inspect database indexes and explain plans, and finally verify latency with automated tests.";
  const q1Res = await alice.json("POST", `/mock-interviews/${session.id}/questions/0/answer`, {
    answer: ans1,
    inputMode: "voice_edited",
    submissionKey: key1,
  });
  assert.equal(q1Res.status, 200);
  const q1Body = await q1Res.json();
  assert.equal(q1Body.duplicate, false);
  assert.equal(q1Body.session.currentIndex, 1);
  assert.equal(q1Body.session.questions[0].inputMode, "voice_edited");
  assert.equal(q1Body.session.questions[0].evaluationStatus, "completed");

  // Duplicate retry with same submissionKey returns 200 duplicate:true without changing score
  const dupSameKey = await (await alice.json("POST", `/mock-interviews/${session.id}/questions/0/answer`, {
    answer: ans1,
    inputMode: "voice_edited",
    submissionKey: key1,
  })).json();
  assert.equal(dupSameKey.duplicate, true);
  assert.deepEqual(dupSameKey.session.questions[0].rubric, q1Body.session.questions[0].rubric);

  // Different submission on already-answered question returns 409
  assert.equal((await alice.json("POST", `/mock-interviews/${session.id}/questions/0/answer`, {
    answer: "overwrite attempt",
    inputMode: "text",
    submissionKey: "different-key",
  })).status, 409);

  // Refresh mid-session returns exact currentIndex (1) and preserved Q1 answer/rubric
  const refreshed = await (await alice.json("GET", "/mock-interviews/" + session.id)).json();
  assert.equal(refreshed.state, "in_progress");
  assert.equal(refreshed.currentIndex, 1);
  assert.equal(refreshed.questions[0].answer, ans1);
  assert.ok(refreshed.questions[0].rubric);

  // AI unavailable during Q2 answer -> answer is still saved safely, rubric null, session completes cleanly
  ai.setMode("outage");
  const q2Res = await (await alice.json("POST", `/mock-interviews/${session.id}/questions/1/answer`, {
    answer: "I validate all user input server-side and use consistent HTTP error responses.",
    inputMode: "text",
    submissionKey: "sub-q1-key-1",
  })).json();
  const completed = q2Res.session;
  assert.equal(completed.state, "completed");
  assert.equal(completed.questions[1].evaluationStatus, "unavailable");
  assert.equal(completed.questions[1].rubric, null);
  assert.ok(completed.questions[1].aiError);

  // Final report numeric scores MUST match the displayed evaluated rubric exactly (Q1 only; Q2 excluded)
  const q1Mean = rubricMean(completed.questions[0].rubric);
  assert.equal(completed.report.answeredCount, 2);
  assert.equal(completed.report.evaluatedCount, 1);
  assert.equal(completed.report.unavailableCount, 1);
  assert.equal(completed.report.overallAverage, q1Mean);
  assert.equal(completed.report.overallPercent, Math.round(q1Mean * 20));
  assert.deepEqual(completed.report.criteriaAverages, completed.questions[0].rubric);
  assert.deepEqual(completed.report, computeSessionReport(completed.questions));

  // Starting a session while AI is unavailable returns 502 cleanly
  assert.equal((await alice.json("POST", "/mock-interviews", {
    interviewType: "hr", company: "Nimbus", role: "Backend Engineer", difficulty: "easy", questionCount: 2, consentExternalAi: true,
  })).status, 502);

  // Due now behaviour preserved
  assert.equal(isDue(app, "2027-01-09"), false);
  assert.equal(isDue(app, "2027-01-10"), true);

  // Delete cleanly
  assert.equal((await alice.json("DELETE", "/mock-interviews/" + session.id)).status, 204);
});
