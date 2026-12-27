import assert from "node:assert/strict";
import { createAiAdapter } from "../server/aiAdapter.js";

const env = process.env;
if ((env.AI_PROVIDER || "gemini").toLowerCase() !== "gemini" || !env.AI_API_KEY) {
  console.log("SKIP: live Gemini smoke test requires AI_PROVIDER=gemini and AI_API_KEY.");
  process.exit(0);
}

const adapter = createAiAdapter(env);
if (!adapter.configured) {
  console.log("SKIP: Gemini provider is not configured.");
  process.exit(0);
}

const checks = [
  ["resume analysis", () => adapter.analyze({
    targetRole: "Junior Full-Stack Developer",
    redactedResume: "Built a React task tracker with Node.js REST endpoints and MongoDB persistence.",
    jobDescription: "Seeking React, Node.js, MongoDB and automated testing experience.",
    missingSkills: ["testing"],
    missingKeywords: [],
  })],
  ["mock question generation", () => adapter.generateMockQuestions({
    interviewType: "project",
    role: "Junior Full-Stack Developer",
    difficulty: "easy",
    experienceLevel: "early-career",
    questionCount: 2,
    jobDescription: "Build and test web applications.",
    redactedResume: "Built a React task tracker.",
  })],
  ["mock answer evaluation", () => adapter.evaluateMockAnswer({
    interviewType: "project",
    question: "Describe a project you built and how you tested it.",
    answer: "I built a small React task tracker, added API validation, and verified the main flow with manual tests.",
    difficulty: "easy",
    role: "Junior Full-Stack Developer",
  })],
  ["cover letter generation", () => adapter.generateCoverLetter({
    company: "Example Company",
    role: "Junior Full-Stack Developer",
    tone: "professional",
    applicantName: "Sample Applicant",
    hasExperience: false,
    skills: ["React", "Node.js"],
    experience: "",
    redactedResume: "Built a React task tracker.",
    jobDescription: "Build and test web applications.",
  })],
  ["career feedback", () => adapter.generateCareerFeedback({
    targetRole: "Junior Full-Stack Developer",
    profile: { experience: "Built a React task tracker.", selfReportedSkills: ["React"], verifiedSkills: [] },
    applications: [{ company: "Example Company", role: "Developer", stage: "Interview" }],
    interviews: [{ role: "Developer", state: "completed", score: 70, strengths: ["clarity"], focusAreas: ["depth"], evaluatedCount: 1 }],
    skillGaps: [{ skill: "Automated testing", priority: "required", requiredCount: 1 }],
  })],
];

for (const [name, run] of checks) {
  const result = await run();
  assert.equal(result.ok, true, `${name}: ${result.error || result.status}`);
  console.log(`PASS: ${name} returned valid Gemini output.`);
}
