import test from "node:test";
import assert from "node:assert/strict";
import { createAiAdapter, fakeAiAdapter, validateCareerFeedback } from "../server/aiAdapter.js";
import { createGeminiAiAdapter } from "../server/geminiAiAdapter.js";

function clientFor(responseOrError) {
  return {
    models: {
      async generateContent() {
        if (responseOrError instanceof Error) throw responseOrError;
        return { text: JSON.stringify(responseOrError) };
      },
    },
  };
}

test("missing Gemini credentials never silently select simulated responses", async () => {
  const adapter = createAiAdapter({ AI_PROVIDER: "gemini", AI_API_KEY: "" });
  assert.equal(adapter.name, "Gemini");
  assert.equal(adapter.configured, false);
  assert.equal((await adapter.generateMockQuestions()).status, "not_configured");
  assert.equal(createAiAdapter({ AI_PROVIDER: "demo" }).name, "Demo mode (simulated)");
  assert.equal(fakeAiAdapter().configured, true);
});

test("Gemini SDK adapter validates successful structured output", async () => {
  const adapter = createGeminiAiAdapter(
    { AI_API_KEY: "test-key", AI_MODEL: "test-model" },
    { client: clientFor({ questions: ["How do you validate input?", "How would you test a failure case?"] }) },
  );
  const result = await adapter.generateMockQuestions({ questionCount: 2, role: "Developer" });
  assert.equal(adapter.model, "test-model");
  assert.equal(result.ok, true);
  assert.equal(result.questions.length, 2);
});

test("Gemini malformed JSON and schema responses fail explicitly", async () => {
  const badJson = createGeminiAiAdapter({ AI_API_KEY: "test" }, {
    client: { models: { async generateContent() { return { text: "{broken" }; } } },
  });
  assert.equal((await badJson.generateMockQuestions({ questionCount: 1 })).status, "malformed");

  const invalidSchema = createGeminiAiAdapter(
    { AI_API_KEY: "test" },
    { client: clientFor({ questions: ["short"] }) },
  );
  assert.equal((await invalidSchema.generateMockQuestions({ questionCount: 1 })).status, "malformed");
});

test("Gemini provider failures are classified without exposing provider details", async () => {
  for (const [error, expected] of [
    [Object.assign(Error("bad credentials"), { status: 401 }), "unauthorized"],
    [Object.assign(Error("limit reached"), { status: 429 }), "quota"],
    [Object.assign(Error("network reset"), { code: "ECONNRESET" }), "unavailable"],
    [Object.assign(Error("provider timeout details"), { name: "TimeoutError" }), "timeout"],
  ]) {
    const adapter = createGeminiAiAdapter(
      { AI_API_KEY: "private-test-key" },
      { client: clientFor(error) },
    );
    const result = await adapter.analyze({});
    assert.equal(result.ok, false);
    assert.equal(result.status, expected);
    assert.ok(!JSON.stringify(result).includes("private-test-key"));
    assert.ok(!JSON.stringify(result).includes(error.message));
  }
});

test("career feedback validation rejects malformed roadmaps", () => {
  assert.equal(validateCareerFeedback({
    summary: "Summary",
    strengths: [],
    focusAreas: [],
    skillsToImprove: [],
    roadmap: [{ week: "one", goal: "Practice", actions: ["Build"] }],
  }).ok, true);
  assert.equal(validateCareerFeedback({
    summary: "Summary",
    strengths: [],
    focusAreas: [],
    skillsToImprove: [],
    roadmap: [{ week: "one", goal: "Practice", actions: [null] }],
  }).ok, false);
});
