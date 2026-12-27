import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { CODING_CATEGORIES, CODING_PROBLEMS, SUPPORTED_LANGUAGES } from "../server/codingProblems.js";
import { isDue } from "../fields.js";

function testRunner() {
  let mode = "accepted";
  return {
    name: "test-isolated-runner",
    configured: true,
    setMode(next) { mode = next; },
    async execute({ code, testCases }) {
      if (mode === "unavailable") {
        return { ok: false, error: "Runner is offline." };
      }
      const status = mode === "accepted" ? "Accepted"
        : mode === "wrong" ? "Wrong Answer"
          : mode === "syntax" ? "Compilation Error"
            : mode === "runtime" ? "Runtime Error"
              : mode === "timeout" ? "Time Limit Exceeded" : "Memory Limit Exceeded";
      return {
        ok: true,
        verdict: status,
        runtimeMs: 17.5,
        memoryBytes: 1024 * 64,
        error: mode === "syntax" ? "Compilation failed." : mode === "runtime" ? "Program exited unsuccessfully." : null,
        results: testCases.map((testCase, index) => ({
          index,
          status: mode === "accepted" ? testCase.expected === null ? "Executed" : "Accepted" : status,
          passed: mode === "accepted" && testCase.expected !== null,
          actual: mode === "accepted" ? testCase.expected ?? "custom output" : code.includes("keyword") ? "incorrect" : "",
        })),
      };
    },
  };
}

test("coding practice persists isolated results, withholds hidden tests, scopes history and protects admin management", async (t) => {
  const runner = testRunner();
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "code_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const server = createServer(
    createApp(db, crypto.randomUUID() + crypto.randomUUID(), mailbox, null, "ab".repeat(32), null, { codeRunner: runner }),
  ).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  t.after(async () => {
    server.close();
    try { await Promise.all(Object.values(db).map((collection) => collection.drop())); }
    finally { await client.close(); }
  });

  function browser() {
    let cookie = "";
    const json = async (method, path, body) => {
      const response = await fetch(base + path, {
        method,
        headers: { "Content-Type": "application/json", cookie, "X-Shortlane": "1" },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const cookies = response.headers.getSetCookie?.() || [];
      if (cookies.length) cookie = cookies.map((item) => item.split(";")[0]).join("; ");
      return response;
    };
    const registerAndVerify = async (email) => {
      assert.equal((await json("POST", "/auth/register", { email, password: "test-password-1" })).status, 201);
      const code = mailbox.messages.filter((item) => item.to === email).at(-1).code;
      assert.equal((await json("POST", "/auth/verify-email", { code })).status, 200);
    };
    return { json, registerAndVerify };
  }

  const alice = browser();
  const bob = browser();
  assert.equal((await alice.json("GET", "/coding")).status, 401);
  await alice.registerAndVerify("alice@example.org");
  await bob.registerAndVerify("bob@example.org");

  const application = await (await alice.json("POST", "/applications", {
    company: "AlgoCo", role: "SWE", stage: "Applied", followUp: "2027-01-10",
  })).json();

  const overview = await (await alice.json("GET", "/coding")).json();
  assert.equal(overview.runner.configured, true);
  assert.deepEqual(overview.languages, SUPPORTED_LANGUAGES);
  const twoSum = CODING_PROBLEMS.find((problem) => problem.id === "two-sum");
  const serializedOverview = JSON.stringify(overview.problems);
  assert.ok(!serializedOverview.includes("hiddenTests"));
  assert.ok(!serializedOverview.includes(twoSum.hiddenTests[0].input));

  const correct = await alice.json("POST", "/coding/submit", {
    problemId: "two-sum",
    language: "javascript",
    code: "test solution",
  });
  assert.equal(correct.status, 201);
  const correctBody = await correct.json();
  assert.equal(correctBody.verdict, "Accepted");
  assert.equal(correctBody.passedCount, 4);
  assert.equal(correctBody.runtimeMs, 17.5);
  assert.equal(correctBody.memoryBytes, 1024 * 64);
  const hiddenResults = correctBody.results.filter((result) => result.hidden);
  assert.equal(hiddenResults.length, twoSum.hiddenTests.length);
  for (const result of hiddenResults) {
    assert.equal(result.input, undefined);
    assert.equal(result.expected, undefined);
    assert.equal(result.actual, undefined);
    for (const hiddenCase of twoSum.hiddenTests) {
      assert.ok(!JSON.stringify(result).includes(hiddenCase.input));
      assert.ok(!JSON.stringify(result).includes(hiddenCase.expected));
    }
  }
  assert.equal((await alice.json("POST", "/coding/submit", {
    problemId: "two-sum",
    language: "javascript",
    code: "second accepted submission",
  })).status, 201);

  runner.setMode("wrong");
  const keywordWrong = await alice.json("POST", "/coding/submit", {
    problemId: "two-sum",
    language: "javascript",
    code: "keyword Map return []",
  });
  assert.equal((await keywordWrong.json()).verdict, "Wrong Answer");

  runner.setMode("syntax");
  const syntax = await alice.json("POST", "/coding/submit", {
    problemId: "two-sum", language: "java", code: "invalid source",
  });
  assert.equal((await syntax.json()).verdict, "Compilation Error");

  runner.setMode("runtime");
  const runtime = await alice.json("POST", "/coding/submit", {
    problemId: "two-sum", language: "cpp", code: "throw runtime error",
  });
  assert.equal((await runtime.json()).verdict, "Runtime Error");

  runner.setMode("timeout");
  const timeout = await alice.json("POST", "/coding/submit", {
    problemId: "two-sum", language: "python", code: "while True: pass",
  });
  assert.equal((await timeout.json()).verdict, "Time Limit Exceeded");

  runner.setMode("memory");
  const memory = await alice.json("POST", "/coding/submit", {
    problemId: "two-sum", language: "python", code: "allocate too much",
  });
  assert.equal((await memory.json()).verdict, "Memory Limit Exceeded");

  runner.setMode("accepted");
  const custom = await alice.json("POST", "/coding/run", {
    problemId: "two-sum", language: "javascript", code: "console.log('output')", input: "1 2",
  });
  const customBody = await custom.json();
  assert.equal(customBody.verdict, "Executed");
  assert.equal(customBody.results[0].actual, "custom output");

  runner.setMode("unavailable");
  const unavailable = await alice.json("POST", "/coding/run", {
    problemId: "two-sum", language: "javascript", code: "console.log(1)",
  });
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).verdict, "Execution Service Error");

  const bobAdmin = await bob.json("GET", "/coding/admin/problems");
  assert.equal(bobAdmin.status, 403);

  const aliceUser = await db.users.findOne({ email: "alice@example.org" });
  await db.memberships.insertOne({
    userId: aliceUser._id,
    institutionId: null,
    role: "admin",
    status: "active",
  });
  const newProblem = {
    id: "tree-depth-test",
    title: "Tree depth test",
    difficulty: "medium",
    category: "Trees",
    description: "Test administrator problem storage.",
    constraints: ["1 <= n <= 10"],
    examples: [{ input: "2", output: "1" }],
    starterCode: {
      javascript: "// starter",
      python: "# starter",
      java: "// starter",
      cpp: "// starter",
    },
    sampleTests: [{ input: "2", expected: "1" }],
    hiddenTests: [{ input: "3", expected: "2" }],
  };
  assert.ok(CODING_CATEGORIES.includes(newProblem.category));
  assert.equal((await alice.json("POST", "/coding/admin/problems", newProblem)).status, 201);
  const adminItems = await (await alice.json("GET", "/coding/admin/problems")).json();
  assert.ok(adminItems.items.some((item) => item.id === newProblem.id && item.hiddenTests[0].input === "3"));
  const filtered = await (await alice.json("GET", "/coding?category=Trees")).json();
  assert.deepEqual(filtered.problems.map((problem) => problem.id), [newProblem.id]);
  assert.ok(!JSON.stringify(filtered.problems).includes("hiddenTests"));
  assert.equal((await alice.json("PUT", `/coding/admin/problems/${newProblem.id}`, {
    ...newProblem, title: "Updated tree depth",
  })).status, 200);
  assert.equal((await alice.json("DELETE", `/coding/admin/problems/${newProblem.id}`)).status, 204);

  const progress = await (await alice.json("GET", "/coding/progress")).json();
  assert.equal(progress.solvedCount, 1);
  assert.equal(progress.attemptedCount, 1);
  assert.equal(progress.totalSubmissions, 7);
  assert.equal(progress.acceptanceRate, 29);
  assert.equal(progress.languageUsage.javascript, 3);
  const solvedProblems = await (await alice.json("GET", "/coding?status=solved")).json();
  assert.deepEqual(solvedProblems.problems.map((problem) => [problem.id, problem.status]), [["two-sum", "solved"]]);

  assert.equal((await (await alice.json("GET", "/coding/submissions")).json()).items.length, 7);
  assert.equal((await (await bob.json("GET", "/coding/submissions")).json()).items.length, 0);
  assert.equal(isDue(application, "2027-01-09"), false);
  assert.equal(isDue(application, "2027-01-10"), true);
});
