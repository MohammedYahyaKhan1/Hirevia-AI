const JUDGE0_LANGUAGE_IDS = {
  javascript: 63,
  python: 71,
  java: 62,
  cpp: 54,
};

const SERVICE_ERROR = {
  ok: false,
  verdict: "Execution Service Error",
  error: "The isolated execution service is unavailable or returned an invalid response.",
  results: [],
  runtimeMs: null,
  memoryBytes: null,
};

function b64(value) {
  return Buffer.from(String(value ?? ""), "utf8").toString("base64");
}

function decode(value) {
  if (typeof value !== "string" || !value) return "";
  return Buffer.from(value, "base64").toString("utf8");
}

function normalizeOutput(value) {
  return String(value ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

function statusFor(description) {
  const status = String(description || "").toLowerCase();
  if (status.includes("internal error") || status.includes("execution service error")) return "Execution Service Error";
  if (status.includes("compilation error")) return "Compilation Error";
  if (status.includes("time limit")) return "Time Limit Exceeded";
  if (status.includes("memory limit") || status.includes("sigkill")) return "Memory Limit Exceeded";
  if (status.includes("runtime error") || status.includes("non zero")) return "Runtime Error";
  if (status === "accepted") return "Accepted";
  if (status === "wrong answer") return "Wrong Answer";
  return null;
}

function decodeError(item) {
  return [
    decode(item.compile_output),
    decode(item.stderr),
    decode(item.message),
  ].filter(Boolean).join("\n").trim().slice(0, 4000) || null;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function submissionsFrom(data) {
  if (Array.isArray(data)) return data;
  return Array.isArray(data?.submissions) ? data.submissions : null;
}

export function httpCodeRunner(env = process.env, fetchImpl = fetch) {
  const rawUrl = String(env.CODE_RUNNER_URL || "").trim();
  if (!rawUrl) {
    return {
      name: "Judge0 (not configured)",
      configured: false,
      warning: "The code execution service is not configured. Set CODE_RUNNER_URL to a secured Judge0 endpoint.",
      async execute() {
        return {
          ...SERVICE_ERROR,
          error: "The code execution service is not configured. Contact the administrator.",
        };
      },
    };
  }
  if (!URL.canParse(rawUrl)) throw Error("CODE_RUNNER_URL must be a valid Judge0 URL.");
  const endpoint = new URL(rawUrl);
  const local = env.NODE_ENV !== "production" && ["localhost", "127.0.0.1", "::1"].includes(endpoint.hostname);
  if (!(endpoint.protocol === "https:" || (local && endpoint.protocol === "http:"))) {
    throw Error("CODE_RUNNER_URL must use HTTPS outside local development.");
  }
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw Error("CODE_RUNNER_URL must not include credentials, a query string, or a fragment.");
  }

  const timeoutMs = Math.min(Math.max(500, Number(env.CODE_RUNNER_TIMEOUT_MS) || 3000), 15000);
  const memoryMb = Math.min(Math.max(32, Number(env.CODE_RUNNER_MEMORY_MB) || 128), 1024);
  const maxProcesses = Math.min(Math.max(1, Number(env.CODE_RUNNER_MAX_PROCESSES) || 20), 100);
  const token = String(env.CODE_RUNNER_TOKEN || "").trim();
  const tokenHeader = String(env.CODE_RUNNER_TOKEN_HEADER || "X-Auth-Token").trim();
  if (!/^[A-Za-z0-9-]+$/.test(tokenHeader)) throw Error("CODE_RUNNER_TOKEN_HEADER is invalid.");
  const languageIds = { ...JUDGE0_LANGUAGE_IDS };
  if (env.CODE_RUNNER_LANGUAGE_IDS) {
    let configuredIds;
    try {
      configuredIds = JSON.parse(env.CODE_RUNNER_LANGUAGE_IDS);
    } catch {
      throw Error("CODE_RUNNER_LANGUAGE_IDS must be a JSON object of language IDs.");
    }
    for (const language of Object.keys(languageIds)) {
      const id = configuredIds?.[language];
      if (id !== undefined) {
        if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
          throw Error(`CODE_RUNNER_LANGUAGE_IDS contains an invalid ID for ${language}.`);
        }
        languageIds[language] = Number(id);
      }
    }
  }
  const headers = { "Content-Type": "application/json" };
  if (env.CODE_RUNNER_EXTRA_HEADERS) {
    let extraHeaders;
    try {
      extraHeaders = JSON.parse(env.CODE_RUNNER_EXTRA_HEADERS);
    } catch {
      throw Error("CODE_RUNNER_EXTRA_HEADERS must be a JSON object.");
    }
    if (!extraHeaders || typeof extraHeaders !== "object" || Array.isArray(extraHeaders)) {
      throw Error("CODE_RUNNER_EXTRA_HEADERS must be a JSON object.");
    }
    for (const [name, value] of Object.entries(extraHeaders)) {
      if (!/^[A-Za-z0-9-]+$/.test(name) || name.toLowerCase() === "content-type" || typeof value !== "string") {
        throw Error("CODE_RUNNER_EXTRA_HEADERS contains an invalid header.");
      }
      headers[name] = value;
    }
  }
  if (token) headers[tokenHeader] = token;

  async function request(path, { body, signal } = {}) {
    const url = new URL(path, endpoint);
    const response = await fetchImpl(url, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    if (!response.ok) throw Error(`Judge0 returned HTTP ${response.status}.`);
    return readJson(response);
  }

  return {
    name: "Judge0",
    configured: true,
    warning: null,
    async execute({ language, code, testCases }) {
      if (!languageIds[language] || !Array.isArray(testCases) || !testCases.length) {
        return { ...SERVICE_ERROR, error: "The execution request is invalid." };
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs + 8000);
      try {
        const submissions = testCases.map((testCase) => {
          const submission = {
            source_code: b64(code),
            language_id: languageIds[language],
            stdin: b64(testCase.input),
            cpu_time_limit: timeoutMs / 1000,
            cpu_extra_time: 1,
            wall_time_limit: Math.min(timeoutMs / 1000 + 2, 17),
            memory_limit: memoryMb * 1024,
            max_processes_and_or_threads: maxProcesses,
            max_file_size: 64,
            enable_network: false,
          };
          if (testCase.expected !== null && testCase.expected !== undefined) {
            submission.expected_output = b64(testCase.expected);
          }
          return submission;
        });
        let response = submissionsFrom(await request("/submissions/batch?base64_encoded=true", {
          body: { submissions },
          signal: controller.signal,
        }));
        if (!Array.isArray(response)) return { ...SERVICE_ERROR };
        const tokens = response.map((item) => item?.token);
        if (tokens.some((item) => typeof item !== "string" || !item)) return { ...SERVICE_ERROR };

        const deadline = Date.now() + timeoutMs + 7000;
        while (response.some((item) => !Number.isInteger(item?.status?.id) || [1, 2].includes(item.status.id))) {
          if (Date.now() >= deadline) {
            return { ...SERVICE_ERROR, error: "Judge0 did not finish the submissions before the service deadline." };
          }
          await new Promise((resolve) => setTimeout(resolve, 300));
          response = submissionsFrom(await request(
            `/submissions/batch?tokens=${encodeURIComponent(tokens.join(","))}&base64_encoded=true`,
            { signal: controller.signal },
          ));
          if (!Array.isArray(response)) return { ...SERVICE_ERROR };
        }

        if (response.length !== testCases.length) return { ...SERVICE_ERROR };
        const resultsByToken = new Map(response.map((item) => [item?.token, item]));
        response = tokens.map((token) => resultsByToken.get(token));
        if (response.some((item) => !item || !Number.isInteger(item.status?.id))) return { ...SERVICE_ERROR };
        const results = response.map((item, index) => {
          const description = item?.status?.description;
          const error = decodeError(item);
          const syntaxFailure = Boolean(decode(item.compile_output))
            || /Syntax Error:|SyntaxError: (?:invalid syntax|unexpected token|unterminated|expected)|invalid syntax/i.test(error || "");
          const status = syntaxFailure
            ? "Compilation Error"
            : statusFor(description);
          const actual = decode(item.stdout);
          const expected = testCases[index].expected;
          let resultStatus;
          if (status === "Execution Service Error") resultStatus = status;
          else if (status && status !== "Accepted" && status !== "Wrong Answer") resultStatus = status;
          else if (status === null) resultStatus = "Runtime Error";
          else if (expected === null || expected === undefined) resultStatus = "Executed";
          else resultStatus = normalizeOutput(actual) === normalizeOutput(expected) ? "Accepted" : "Wrong Answer";
          const time = item.time === null || item.time === undefined ? null : Number(item.time);
          const memory = item.memory === null || item.memory === undefined ? null : Number(item.memory);
          return {
            index,
            status: resultStatus,
            passed: resultStatus === "Accepted",
            actual: actual.slice(0, 5000),
            actualTruncated: actual.length > 5000,
            error,
            runtimeMs: time !== null && Number.isFinite(time) ? time * 1000 : null,
            memoryBytes: memory !== null && Number.isFinite(memory) ? memory * 1024 : null,
          };
        });
        if (results.some((item) => item.status === "Execution Service Error")) return { ...SERVICE_ERROR };
        const priority = [
          "Compilation Error",
          "Memory Limit Exceeded",
          "Time Limit Exceeded",
          "Runtime Error",
        ];
        const verdict = priority.find((candidate) => results.some((item) => item.status === candidate))
          || (results.every((item) => item.status === "Executed")
            ? "Executed"
            : results.every((item) => item.passed) ? "Accepted" : "Wrong Answer");
        const errors = results.map((item) => item.error).filter(Boolean);
        return {
          ok: true,
          verdict,
          error: errors.length ? errors.join("\n").slice(0, 4000) : null,
          results,
          runtimeMs: results.every((item) => Number.isFinite(item.runtimeMs))
            ? Math.max(...results.map((item) => item.runtimeMs))
            : null,
          memoryBytes: results.every((item) => Number.isFinite(item.memoryBytes))
            ? Math.max(...results.map((item) => item.memoryBytes))
            : null,
        };
      } catch (error) {
        if (error?.name === "AbortError") {
          return { ...SERVICE_ERROR, error: "The execution service did not respond before its request timeout." };
        }
        return { ...SERVICE_ERROR };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
