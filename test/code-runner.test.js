import test from "node:test";
import assert from "node:assert/strict";
import { httpCodeRunner } from "../server/codeRunner.js";

const testCase = { input: "2 3\n1 2", expected: "0 1" };
const b64 = (value) => Buffer.from(value).toString("base64");

function response(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("missing configuration fails closed without creating a simulated runner", async () => {
  const runner = httpCodeRunner({});
  assert.equal(runner.configured, false);
  assert.equal(runner.simulated, undefined);
  assert.match(runner.warning, /not configured/i);
  const result = await runner.execute({ language: "javascript", code: "print(1)", testCases: [testCase] });
  assert.equal(result.ok, false);
  assert.equal(result.verdict, "Execution Service Error");
  assert.equal(result.runtimeMs, null);
});

test("Judge0 requests carry supported language IDs, per-test stdin and sandbox limits", async () => {
  const languageIds = { javascript: 63, python: 71, java: 62, cpp: 54 };
  for (const [language, languageId] of Object.entries(languageIds)) {
    let body;
    let requestUrl;
    let requestHeaders;
    const runner = httpCodeRunner({
      CODE_RUNNER_URL: "https://judge0.example/",
      CODE_RUNNER_TOKEN: "test-token",
      CODE_RUNNER_TIMEOUT_MS: "1500",
      CODE_RUNNER_MEMORY_MB: "192",
    }, async (url, options) => {
      requestUrl = String(url);
      requestHeaders = options.headers;
      body = JSON.parse(options.body).submissions;
      return response([{
        token: "job-1",
        status: { id: 3, description: "Accepted" },
        stdout: b64(testCase.expected),
        time: "0.015",
        memory: 512,
      }]);
    });

    const result = await runner.execute({ language, code: "program", testCases: [testCase] });
    assert.equal(result.verdict, "Accepted");
    assert.equal(result.runtimeMs, 15);
    assert.equal(result.memoryBytes, 512 * 1024);
    assert.equal(requestUrl, "https://judge0.example/submissions/batch?base64_encoded=true");
    assert.equal(requestHeaders["X-Auth-Token"], "test-token");
    assert.equal(body[0].language_id, languageId);
    assert.equal(Buffer.from(body[0].source_code, "base64").toString(), "program");
    assert.equal(Buffer.from(body[0].stdin, "base64").toString(), testCase.input);
    assert.equal(Buffer.from(body[0].expected_output, "base64").toString(), testCase.expected);
    assert.equal(body[0].memory_limit, 192 * 1024);
    assert.equal(body[0].enable_network, false);
    assert.equal(body[0].max_processes_and_or_threads, 20);
    assert.equal(body[0].max_file_size, 64);
  }
});

test("Judge0 output is compared server-side even when its status says Accepted", async () => {
  const runner = httpCodeRunner({ CODE_RUNNER_URL: "https://judge0.example" }, async () => response([{
    token: "job-1",
    status: { id: 3, description: "Accepted" },
    stdout: b64("keyword but incorrect"),
    time: null,
    memory: null,
  }]));
  const result = await runner.execute({
    language: "javascript",
    code: "keyword",
    testCases: [testCase],
  });
  assert.equal(result.verdict, "Wrong Answer");
  assert.equal(result.results[0].passed, false);
  assert.equal(result.runtimeMs, null);
  assert.equal(result.memoryBytes, null);
});

test("output comparison normalizes CRLF and trailing whitespace and bounds returned output", async () => {
  const runner = httpCodeRunner({ CODE_RUNNER_URL: "https://judge0.example" }, async () => response([{
    token: "job-1",
    status: { id: 3, description: "Accepted" },
    stdout: b64(`${testCase.expected}  \r\n${"x".repeat(6000)}`),
    time: "0.01",
    memory: 10,
  }]));
  const result = await runner.execute({
    language: "javascript",
    code: "program",
    testCases: [{ ...testCase, expected: `${testCase.expected}\n${"x".repeat(6000)}` }],
  });
  assert.equal(result.verdict, "Accepted");
  assert.equal(result.results[0].actual.length, 5000);
  assert.equal(result.results[0].actualTruncated, true);
});

test("Judge0 maps compile, runtime, time and memory verdicts", async () => {
  const cases = [
    ["Compilation Error", "Compilation Error"],
    ["Runtime Error (NZEC)", "Runtime Error"],
    ["Time Limit Exceeded", "Time Limit Exceeded"],
    ["Memory Limit Exceeded", "Memory Limit Exceeded"],
  ];
  for (const [description, verdict] of cases) {
    const runner = httpCodeRunner({ CODE_RUNNER_URL: "https://judge0.example" }, async () => response([{
      token: "job-1",
      status: { id: 6, description },
      stdout: null,
      compile_output: description === "Compilation Error" ? b64("syntax details") : null,
      stderr: null,
      time: null,
      memory: null,
    }]));
    const result = await runner.execute({
      language: "python",
      code: "invalid",
      testCases: [testCase],
    });
    assert.equal(result.verdict, verdict);
    assert.equal(result.results[0].passed, false);
    if (verdict === "Compilation Error") assert.match(result.error, /syntax details/);
  }
});

test("Judge0 polling waits for batch tokens and malformed or unavailable providers fail explicitly", async () => {
  let polls = 0;
  const pollingRunner = httpCodeRunner({ CODE_RUNNER_URL: "https://judge0.example" }, async (_url, options) => {
    if (options.method === "POST") {
      return response([{ token: "job-1" }, { token: "job-2" }]);
    }
    polls++;
    return response({ submissions: [{
      token: "job-2",
      status: { id: 3, description: "Accepted" },
      stdout: b64("second"),
      time: "0.01",
      memory: 256,
    }, {
      token: "job-1",
      status: { id: 3, description: "Accepted" },
      stdout: b64(testCase.expected),
      time: "0.01",
      memory: 256,
    }] });
  });
  const polled = await pollingRunner.execute({
    language: "javascript",
    code: "program",
    testCases: [testCase, { input: "second input", expected: "second" }],
  });
  assert.equal(polled.verdict, "Accepted");
  assert.deepEqual(polled.results.map((item) => item.actual), [testCase.expected, "second"]);
  assert.equal(polls, 1);

  const unavailableRunner = httpCodeRunner({ CODE_RUNNER_URL: "https://judge0.example" }, async () => response({}, 429));
  assert.equal((await unavailableRunner.execute({
    language: "javascript", code: "program", testCases: [testCase],
  })).verdict, "Execution Service Error");

  const malformedRunner = httpCodeRunner({ CODE_RUNNER_URL: "https://judge0.example" }, async () => response({ invalid: true }));
  assert.equal((await malformedRunner.execute({
    language: "javascript", code: "program", testCases: [testCase],
  })).ok, false);
});

test("interpreted-language syntax errors are classified as compilation errors", async () => {
  const runner = httpCodeRunner({ CODE_RUNNER_URL: "https://judge0.example" }, async () => response([{
    token: "job-1",
    status: { id: 11, description: "Runtime Error (NZEC)" },
    stdout: null,
    stderr: b64("File main.py, line 1\nSyntaxError: invalid syntax"),
    time: null,
    memory: null,
  }]));
  const result = await runner.execute({
    language: "python",
    code: "if True print(",
    testCases: [testCase],
  });
  assert.equal(result.verdict, "Compilation Error");
});

test("Judge0 endpoint configuration rejects insecure production URLs and invalid language IDs", () => {
  assert.throws(
    () => httpCodeRunner({ CODE_RUNNER_URL: "http://runner.example", NODE_ENV: "production" }),
    /HTTPS/,
  );
  assert.throws(
    () => httpCodeRunner({
      CODE_RUNNER_URL: "https://runner.example",
      CODE_RUNNER_LANGUAGE_IDS: JSON.stringify({ java: "not-an-id" }),
    }),
    /invalid ID/,
  );
});
