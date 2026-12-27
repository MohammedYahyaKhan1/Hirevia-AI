import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { QUESTION_BANK, VALID_TOPIC_KEYS } from "../server/prepBank.js";
import { isDue } from "../fields.js";

test("question bank covers all 10 required topics with valid keys and explanations", () => {
  const expected = ["aptitude", "reasoning", "verbal", "python", "javascript", "sql", "dbms", "os", "networks", "mern"];
  for (const key of expected) {
    assert.ok(VALID_TOPIC_KEYS.includes(key));
    const items = QUESTION_BANK.filter((q) => q.topic === key);
    assert.ok(items.length >= 2, `Topic ${key} should have at least 2 questions`);
    for (const q of items) {
      assert.equal(q.options.length, 4);
      assert.ok(q.correctIndex >= 0 && q.correctIndex < 4);
      assert.ok(q.explanation.length > 10);
    }
  }
});

test("prep library hides answer keys in active tests, supports refresh resume, enforces server-side timeout, deduplicates repeat submit, and tracks per-topic progress", async (t) => {
  let time = new Date("2027-01-10T10:00:00Z");
  const prepClock = () => new Date(time);
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "prep_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const server = createServer(
    createApp(db, crypto.randomUUID() + crypto.randomUUID(), mailbox, null, "ab".repeat(32), null, { prepClock }),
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
  assert.equal((await alice.json("GET", "/prep")).status, 401);
  await alice.registerAndVerify("alice@example.org");
  await bob.registerAndVerify("bob@example.org");

  // Preserve Due now
  const app = await (await alice.json("POST", "/applications", {
    company: "TestCo", role: "SWE", stage: "Applied", followUp: "2027-01-10",
  })).json();

  // Bookmark & practice a SQL question
  const sqlQ = QUESTION_BANK.find((q) => q.topic === "sql");
  assert.equal((await alice.json("POST", `/prep/questions/${sqlQ.id}/bookmark`, {})).status, 201);
  const practiceRes = await (await alice.json("POST", `/prep/questions/${sqlQ.id}/practice`, {
    selectedIndex: sqlQ.correctIndex,
  })).json();
  assert.equal(practiceRes.correct, true);
  assert.ok(practiceRes.explanation);

  // Start a 2-question timed test on JavaScript (5 minutes)
  const testRes = await alice.json("POST", "/prep/tests", {
    topics: ["javascript"],
    questionCount: 2,
    durationMinutes: 5,
  });
  assert.equal(testRes.status, 201);
  const active = await testRes.json();
  assert.equal(active.state, "in_progress");
  assert.equal(active.questions.length, 2);

  // Answer keys MUST be omitted from active test responses
  for (const q of active.questions) {
    assert.equal(q.correctIndex, undefined);
    assert.equal(q.explanation, undefined);
  }
  assert.equal(active.result, null);

  // Bob cannot read, answer, or submit Alice's test
  assert.equal((await bob.json("GET", "/prep/tests/" + active.id)).status, 404);
  assert.equal((await bob.json("PUT", `/prep/tests/${active.id}/answers`, { questionId: active.questions[0].id, selectedIndex: 0 })).status, 404);

  // Save Q1 answer (correct), then simulate refresh mid-test
  const q1Full = QUESTION_BANK.find((q) => q.id === active.questions[0].id);
  await alice.json("PUT", `/prep/tests/${active.id}/answers`, { questionId: q1Full.id, selectedIndex: q1Full.correctIndex });

  const resumed = (await (await alice.json("GET", "/prep")).json()).activeAttempt;
  assert.equal(resumed.id, active.id);
  assert.equal(resumed.answers[q1Full.id], q1Full.correctIndex);
  assert.equal(resumed.questions[0].correctIndex, undefined, "Resumed active test must still hide answer keys");

  // Submit test and verify repeat submission returns duplicate:true without re-scoring
  const sub1 = await (await alice.json("POST", `/prep/tests/${active.id}/submit`)).json();
  assert.equal(sub1.duplicate, false);
  assert.equal(sub1.attempt.state, "submitted");
  assert.equal(sub1.attempt.result.correct, 1);
  assert.equal(sub1.attempt.result.total, 2);
  assert.equal(sub1.attempt.result.accuracyPercent, 50);
  // Answer keys revealed AFTER submission
  assert.ok(sub1.attempt.questions[0].correctIndex !== undefined);
  assert.ok(sub1.attempt.questions[0].explanation);

  const sub2 = await (await alice.json("POST", `/prep/tests/${active.id}/submit`)).json();
  assert.equal(sub2.duplicate, true);
  assert.equal(sub2.attempt.result.correct, 1);

  // Start a second timed test and test SERVER-SIDE TIMEOUT
  const t2 = await (await alice.json("POST", "/prep/tests", {
    topics: ["python"],
    questionCount: 2,
    durationMinutes: 1,
  })).json();
  // Advance server clock past deadline (2 minutes > 1 minute)
  time = new Date(time.getTime() + 120000);
  const lateAnswer = await alice.json("PUT", `/prep/tests/${t2.id}/answers`, {
    questionId: t2.questions[0].id,
    selectedIndex: 0,
  });
  assert.equal(lateAnswer.status, 409);
  const lateBody = await lateAnswer.json();
  assert.equal(lateBody.code, "TIME_EXPIRED");
  assert.equal(lateBody.attempt.state, "timed_out");

  // Verify topic-wise progress reflects SQL practice (1/1) and JavaScript timed test (1/2)
  const overview = await (await alice.json("GET", "/prep")).json();
  const sqlProg = overview.progress.find((p) => p.topic === "sql");
  const jsProg = overview.progress.find((p) => p.topic === "javascript");
  assert.equal(sqlProg.practiceCorrect, 1);
  assert.equal(sqlProg.practiced, 1);
  assert.equal(jsProg.testCorrect, 1);
  assert.equal(jsProg.testQuestions, 2);
  assert.equal(jsProg.accuracyPercent, 50);

  // Due now preserved
  assert.equal(isDue(app, "2027-01-09"), false);
  assert.equal(isDue(app, "2027-01-10"), true);
});
