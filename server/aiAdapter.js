import { createGeminiAiAdapter } from "./geminiAiAdapter.js";

function stripTags(value, maxLen) {
  return String(value || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function validateAiFeedback(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "AI output must be a JSON object." };
  }
  const { summary, grammarFeedback, projectImprovements } = raw;
  if (typeof summary !== "string" || !summary.trim() || summary.length > 500) {
    return { ok: false, error: "AI summary is missing or invalid." };
  }
  if (!Array.isArray(grammarFeedback) || grammarFeedback.length > 10 ||
      grammarFeedback.some((item) => typeof item !== "string" || !item.trim() || item.length > 300)) {
    return { ok: false, error: "AI grammar feedback is invalid." };
  }
  if (!Array.isArray(projectImprovements) || projectImprovements.length > 10 ||
      projectImprovements.some((item) => typeof item !== "string" || !item.trim() || item.length > 350)) {
    return { ok: false, error: "AI project improvements are invalid." };
  }
  const optionalLists = [
    ["strengths", 10, 240],
    ["areasForImprovement", 10, 240],
    ["recommendations", 10, 300],
    ["formattingIssues", 10, 240],
    ["improvedProjectDescriptions", 5, 800],
  ];
  for (const [key, maxItems, maxLength] of optionalLists) {
    if (raw[key] !== undefined && (!Array.isArray(raw[key]) || raw[key].length > maxItems ||
        raw[key].some((item) => typeof item !== "string" || !item.trim() || item.length > maxLength))) {
      return { ok: false, error: `AI ${key} is invalid.` };
    }
  }
  if (raw.professionalSummary !== undefined &&
      (typeof raw.professionalSummary !== "string" || raw.professionalSummary.length > 1200)) {
    return { ok: false, error: "AI professional summary is invalid." };
  }
  return {
    ok: true,
    value: {
      summary: stripTags(summary, 400),
      grammarFeedback: grammarFeedback.map((g) => stripTags(g, 240)),
      projectImprovements: projectImprovements.map((p) => stripTags(p, 300)),
      strengths: cleanStringList(raw.strengths, 10, 240),
      areasForImprovement: cleanStringList(raw.areasForImprovement, 10, 240),
      recommendations: cleanStringList(raw.recommendations, 10, 300),
      formattingIssues: cleanStringList(raw.formattingIssues, 10, 240),
      professionalSummary: optionalCleanText(raw.professionalSummary, 1200),
      improvedProjectDescriptions: cleanStringList(raw.improvedProjectDescriptions, 5, 800),
    },
  };
}

function cleanStringList(value, maxItems, maxLength) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, maxItems)
    .filter((item) => typeof item === "string" && item.trim() && item.length <= maxLength)
    .map((item) => stripTags(item, maxLength));
}

function optionalCleanText(value, maxLength) {
  return typeof value === "string" && value.trim() && value.length <= maxLength
    ? stripTags(value, maxLength)
    : "";
}

export function validateCareerFeedback(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "AI career feedback must be a JSON object." };
  }
  if (typeof raw.summary !== "string" || !raw.summary.trim() || raw.summary.length > 800) {
    return { ok: false, error: "AI career feedback summary is invalid." };
  }
  const lists = [
    ["strengths", 8, 300],
    ["focusAreas", 8, 300],
    ["skillsToImprove", 12, 200],
  ];
  for (const [key, maxItems, maxLength] of lists) {
    if (!Array.isArray(raw[key]) || raw[key].length > maxItems ||
        raw[key].some((item) => typeof item !== "string" || !item.trim() || item.length > maxLength)) {
      return { ok: false, error: `AI career feedback ${key} is invalid.` };
    }
  }
  const strengths = cleanStringList(raw.strengths, 8, 300);
  const focusAreas = cleanStringList(raw.focusAreas, 8, 300);
  const skillsToImprove = cleanStringList(raw.skillsToImprove, 12, 200);
  if (!Array.isArray(raw.roadmap) || raw.roadmap.length > 12 ||
      raw.roadmap.some((item) => !item || typeof item !== "object" ||
        typeof item.week !== "string" || item.week.length > 40 ||
        typeof item.goal !== "string" || !item.goal.trim() || item.goal.length > 300 ||
        !Array.isArray(item.actions) || item.actions.length > 5 ||
        item.actions.some((action) => typeof action !== "string" || !action.trim() || action.length > 300))) {
    return { ok: false, error: "AI career roadmap is invalid." };
  }
  return {
    ok: true,
    value: {
      summary: stripTags(raw.summary, 700),
      strengths,
      focusAreas,
      skillsToImprove,
      roadmap: raw.roadmap.map((item) => ({
        week: stripTags(item.week, 40),
        goal: stripTags(item.goal, 260),
        actions: cleanStringList(item.actions, 5, 260),
      })),
    },
  };
}

export function validateCoverLetterDraft(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "AI cover letter response must be a JSON object." };
  }
  const { draft } = raw;
  if (typeof draft !== "string" || draft.trim().length < 20 || draft.length > 8000) {
    return { ok: false, error: "AI cover letter draft is missing or invalid." };
  }
  const cleaned = draft
    .replace(/<[^>]+>/g, " ")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .trim()
    .slice(0, 6000);
  if (cleaned.length < 20) return { ok: false, error: "AI cover letter draft was empty after sanitization." };
  return { ok: true, value: { draft: cleaned } };
}

export function detectInventedMetrics(draft, suppliedSourceText) {
  const sourceLower = String(suppliedSourceText || "").toLowerCase().replace(/,/g, "");
  const draftText = String(draft || "");
  const metricPattern = /\b\d+(?:\.\d+)?%|\b\d+(?:,\d{3})+\+?|\b\d+x\b|(?:₹|\$|€|£)\s?\d+(?:,\d{3})*(?:\.\d+)?[kmb]?|\b\d+\+?\s*(?:users|customers|clients|ms|requests|downloads|engineers|students|million|billion|thousand)\b/gi;
  const flagged = [];
  const seen = new Set();
  for (const match of draftText.matchAll(metricPattern)) {
    const raw = match[0].trim();
    const norm = raw.toLowerCase().replace(/,/g, "");
    if (seen.has(norm)) continue;
    seen.add(norm);
    // Check if the exact normalized metric OR its numeric core appears in supplied facts.
    const numCore = norm.match(/\d+(?:\.\d+)?/)?.[0];
    if (!sourceLower.includes(norm) && !(numCore && numCore.length >= 2 && new RegExp(`(?<!\\d)${numCore.replace(".", "\\.")}(?!\\d)`).test(sourceLower))) {
      flagged.push(raw);
    }
  }
  return flagged;
}

export function validateMockQuestions(raw, expectedCount = 5) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray(raw.questions)) {
    return { ok: false, error: "AI questions response must contain a questions array." };
  }
  if (raw.questions.length !== expectedCount || raw.questions.length > 10 ||
      raw.questions.some((q) => typeof q !== "string" || q.trim().length < 10 || q.length > 350)) {
    return { ok: false, error: "AI returned an invalid number or format of interview questions." };
  }
  return { ok: true, value: { questions: raw.questions.map((q) => stripTags(q, 350)) } };
}

export function validateMockEvaluation(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "AI evaluation must be a JSON object." };
  }
  const r = raw.rubric;
  const keys = ["accuracy", "clarity", "completeness", "relevance", "specificity", "depth"];
  if (!r || typeof r !== "object" || Array.isArray(r)) {
    return { ok: false, error: "AI evaluation rubric is missing." };
  }
  const rubric = {};
  for (const key of keys) {
    const val = r[key];
    if (!Number.isInteger(val) || val < 1 || val > 5) {
      return { ok: false, error: `AI rubric score for ${key} must be an integer from 1 to 5.` };
    }
    rubric[key] = val;
  }
  if (typeof raw.feedback !== "string" || !raw.feedback.trim() || raw.feedback.length > 1000) {
    return { ok: false, error: "AI evaluation feedback is invalid." };
  }
  if (typeof raw.sampleAnswer !== "string" || !raw.sampleAnswer.trim() || raw.sampleAnswer.length > 1500) {
    return { ok: false, error: "AI sample answer is invalid." };
  }
  const improvements = Array.isArray(raw.improvements)
    ? raw.improvements.filter((i) => typeof i === "string" && i.trim()).slice(0, 6).map((i) => stripTags(i, 240))
    : [];
  if (raw.followUpQuestion !== undefined &&
      (typeof raw.followUpQuestion !== "string" || raw.followUpQuestion.length > 500)) {
    return { ok: false, error: "AI follow-up question is invalid." };
  }
  return {
    ok: true,
    value: {
      rubric,
      feedback: stripTags(raw.feedback, 800),
      sampleAnswer: stripTags(raw.sampleAnswer, 1200),
      improvements,
      followUpQuestion: optionalCleanText(raw.followUpQuestion, 450),
    },
  };
}

export function fakeAiAdapter({ mode = "ok", feedback = null, coverLetterDraft = null } = {}) {
  let currentMode = mode;
  return {
    name: "Demo mode (simulated)",
    configured: true,
    setMode(next) { currentMode = next; },
    async generateMockQuestions({ interviewType, company, role, difficulty, questionCount }) {
      if (currentMode === "outage") {
        return { ok: false, status: "unavailable", error: "AI interview service is currently unavailable." };
      }
      if (currentMode === "timeout") {
        return { ok: false, status: "timeout", error: "AI interview request timed out." };
      }
      if (currentMode === "malformed") {
        return { ok: false, status: "malformed", error: validateMockQuestions({ nope: true }).error };
      }
      const bank = {
        technical: [
          `For the ${role} role at ${company}, walk through how you debug a slow API endpoint (${difficulty}).`,
          `How would you design data validation and error handling for a web application at ${company}?`,
          `Explain a core trade-off between relational and document databases relevant to ${role}.`,
          `How do you write reliable automated tests to prevent regressions in ${role} work?`,
          `Describe how you prevent unauthorized access to another user's records in a REST API.`,
          `What steps do you take to keep client state in sync after a temporary network outage?`,
          `How would you handle pagination and sorting stably on a large collection?`,
          `Explain how you protect sensitive credentials and environment variables in production.`,
          `Walk through diagnosing a race condition between two concurrent database writes.`,
          `How would you measure whether a performance optimization actually helped?`,
        ],
        hr: [
          `Why are you interested in the ${role} opportunity at ${company}?`,
          `How do you organize your time when managing competing deadlines?`,
          `What kind of feedback helps you improve most quickly?`,
          `What are you hoping to learn during your first 90 days as a ${role}?`,
          `Tell us about a strength that helps you collaborate well with a team.`,
          `How do you handle a task when the initial requirements are unclear?`,
          `What motivates you to do your best work in a placement or early-career role?`,
          `How do you stay calm and communicate clearly when a milestone slips?`,
          `What values matter most to you in an engineering team culture?`,
          `Do you have a preferred way of receiving mentorship and code reviews?`,
        ],
        behavioural: [
          `Tell me about a time you solved a difficult technical bug and how you verified the fix.`,
          `Describe a situation where you disagreed with a teammate and how you resolved it.`,
          `Share an example of a project where you had to learn a new tool quickly.`,
          `Tell me about a mistake you made on a project and what you changed afterward.`,
          `Describe a time you prioritized quality or security under a tight deadline.`,
          `Give an example of how you communicated a complex technical concept to someone non-technical.`,
          `Tell me about a time you improved an existing process or codebase.`,
          `Share an example of handling ambiguous requirements on a team project.`,
          `Describe a project you are proud of and your specific contribution to it.`,
          `Tell me about a time you asked for help effectively when blocked.`,
        ],
        resume: [
          `Walk through the most recent project listed on your resume and explain your architecture choices for ${role}.`,
          `Which skill on your resume would be most immediately useful at ${company}, and how have you applied it?`,
          `Pick one project from your resume and describe how you tested edge cases.`,
          `If you rebuilt a project from your resume today for ${company}, what would you change first?`,
          `Explain a technical limitation or trade-off in one of the projects on your resume.`,
          `How does the work summarized on your resume prepare you for the ${difficulty} expectations of ${role}?`,
          `Walk through the hardest bug you encountered in a project listed on your resume.`,
          `Describe how you handled security or validation in a resume project.`,
          `Which part of your resume project was built solo versus collaboratively?`,
          `What measurable or verifiable outcome did you observe from a resume project?`,
        ],
        project: [
          `Walk me through a project relevant to the ${role} role and the problem it solves.`,
          `What was your specific contribution to a project, and how did you verify the outcome?`,
          `Describe a technical trade-off you made while building one of your projects.`,
          `How did you divide work and handle blockers on a collaborative project?`,
          `What would you improve first if you had another week on the project?`,
          `How did you test the most important user flow in your project?`,
          `What did you learn from a project challenge that changed your approach?`,
          `Explain one design choice in a project and an alternative you considered.`,
          `How does your project experience relate to this ${difficulty} ${role} position?`,
          `What evidence can you share to show your project works as intended?`,
        ],
      };
      const pool = bank[interviewType] || bank.technical;
      return { ok: true, status: "completed", questions: pool.slice(0, questionCount) };
    },
    async evaluateMockAnswer({ question, answer }) {
      if (currentMode === "outage") {
        return { ok: false, status: "unavailable", error: "AI evaluation service is currently unavailable." };
      }
      if (currentMode === "timeout") {
        return { ok: false, status: "unavailable", error: "AI evaluation request timed out." };
      }
      if (currentMode === "malformed") {
        return { ok: false, status: "malformed", error: validateMockEvaluation({ rubric: { clarity: 99 } }).error };
      }
      // Deterministic scoring based strictly on observable answer content (length, structure, concrete detail).
      const words = String(answer || "").trim().split(/\s+/).filter(Boolean).length;
      const hasStructure = /first|second|then|because|therefore|result|verified|tested|example|step/i.test(answer);
      const hasDetail = /\b(api|database|index|test|error|auth|query|state|cache|latency|bug|react|node|sql|mongo)\b/i.test(answer);
      const clamp = (n) => Math.max(1, Math.min(5, Math.round(n)));
      const rubric = {
        clarity: clamp(words >= 30 ? (hasStructure ? 5 : 4) : words >= 12 ? 3 : 2),
        relevance: clamp(words >= 15 ? 4 : words >= 5 ? 3 : 2),
        specificity: clamp(hasDetail && words >= 20 ? 4 : hasDetail ? 3 : 2),
        depth: clamp(hasDetail && hasStructure && words >= 35 ? 4 : hasDetail ? 3 : 2),
        accuracy: clamp(hasDetail ? 4 : 2),
        completeness: clamp(words >= 35 && hasStructure ? 4 : words >= 15 ? 3 : 2),
      };
      const checked = validateMockEvaluation({
        rubric,
        feedback: `Based solely on your written answer (${words} words): ${hasStructure ? "clear logical sequencing detected." : "add clearer step-by-step structure."} ${hasDetail ? "Concrete technical terms were referenced." : "Include specific technical details or a concrete example."}`,
        sampleAnswer: `For "${question.slice(0, 100)}", start with the context and constraint, walk through the concrete steps you took, explain one trade-off, and close with how you verified the result.`,
        followUpQuestion: "What specific evidence or result did you use to verify that approach?",
        improvements: [
          hasStructure ? "Keep structuring responses with situation, action, and verification." : "Use explicit sequencing (context, action, verification).",
          hasDetail ? "Name the exact check or test you used to confirm your outcome." : "Reference a concrete project detail or constraint from your own work.",
        ],
      });
      return { ok: true, status: "completed", evaluation: checked.value };
    },
    async generateCoverLetter({ company, role, recruiterName, tone, applicantName, hasExperience, skills = [] }) {
      if (currentMode === "outage") {
        return { ok: false, status: "failed", error: "AI cover letter service is currently unavailable." };
      }
      if (currentMode === "timeout") {
        return { ok: false, status: "timeout", error: "AI cover letter request timed out." };
      }
      if (currentMode === "malformed") {
        return { ok: false, status: "malformed", error: validateCoverLetterDraft({ draft: 42 }).error };
      }
      if (currentMode === "invented_metrics") {
        const draft = [
          `Dear ${recruiterName || "Hiring Team"},`,
          "",
          `I am writing to apply for the ${role} position at ${company}.`,
          "In my previous work I improved throughput by 450% and served 250,000 users.",
          "",
          "Sincerely,",
          applicantName || "Applicant",
        ].join("\n");
        return { ok: true, status: "completed", draft };
      }
      if (coverLetterDraft) {
        const checked = validateCoverLetterDraft({ draft: coverLetterDraft });
        if (!checked.ok) return { ok: false, status: "malformed", error: checked.error };
        return { ok: true, status: "completed", draft: checked.value.draft };
      }
      const greeting = recruiterName ? `Dear ${recruiterName},` : "Dear Hiring Team,";
      const opening = tone === "concise"
        ? `I am applying for the ${role} role at ${company}.`
        : tone === "enthusiastic"
          ? `I am excited to apply for the ${role} opportunity at ${company}!`
          : `I am writing to express my interest in the ${role} position at ${company}.`;
      const skillsLine = skills.length
        ? `My background includes hands-on work with ${skills.slice(0, 5).join(", ")}.`
        : "I have focused on building practical software projects and strengthening my core fundamentals.";
      const body = hasExperience
        ? `${skillsLine} Using only the experience documented in my profile and resume, I would welcome the chance to contribute reliably to the ${company} team.`
        : `${skillsLine} While I do not have prior formal work experience listed, I have invested in hands-on projects and coursework and am eager to learn and contribute as a ${role}.`;
      const draft = [
        greeting,
        "",
        opening,
        "",
        body,
        "",
        "Thank you for considering my application. I look forward to hearing from you.",
        "",
        "Sincerely,",
        applicantName || "[Your Name]",
      ].join("\n");
      return { ok: true, status: "completed", draft };
    },
    async analyze({ missingSkills = [], missingKeywords = [] }) {
      if (currentMode === "outage") {
        return { ok: false, status: "failed", error: "AI feedback service is currently unavailable." };
      }
      if (currentMode === "timeout") {
        return { ok: false, status: "failed", error: "AI feedback request timed out." };
      }
      if (currentMode === "malformed") {
        const checked = validateAiFeedback({ unexpected: true, summary: 123 });
        return { ok: false, status: "malformed", error: checked.error };
      }
      const raw = feedback || {
        summary: "Hirevia AI estimate generated from redacted resume data only. No experience was added or invented.",
        grammarFeedback: [
          "Lead bullet points with concrete action verbs and keep verb tense consistent (past tense for completed work).",
          "Keep bullet points concise (one to two lines) and avoid repeating the same opening verb.",
        ],
        projectImprovements: [
          missingSkills.length
            ? `If you genuinely used any of these required skills (${missingSkills.slice(0, 4).join(", ")}), highlight where they appeared in existing projects.`
            : "Your resume covers the detected skills; clarify project scope, architecture, and verification steps for stronger impact.",
          missingKeywords.length
            ? `Clarify existing work using accurate domain terms such as ${missingKeywords.slice(0, 4).join(", ")} where truthful.`
            : "Add verifiable outcomes (e.g., latency, coverage, or user counts you actually measured) to existing project descriptions.",
        ],
      };
      const checked = validateAiFeedback(raw);
      if (!checked.ok) return { ok: false, status: "malformed", error: checked.error };
      return { ok: true, status: "completed", feedback: checked.value };
    },
    async generateCareerFeedback() {
      if (currentMode !== "ok") {
        return { ok: false, status: currentMode === "timeout" ? "timeout" : "unavailable", error: "Demo career feedback is unavailable." };
      }
      const checked = validateCareerFeedback({
        summary: "Demo-only simulated feedback. Connect a real AI provider for personalized recommendations.",
        strengths: ["Your practice and application records are being tracked."],
        focusAreas: ["Review your actual interview and skill-gap history."],
        skillsToImprove: [],
        roadmap: [{ week: "1", goal: "Choose one role-aligned skill to practice.", actions: ["Review official documentation.", "Build a small verified example."] }],
      });
      return { ok: true, status: "completed", feedback: checked.value };
    },
  };
}

export function createAiAdapter(env = process.env) {
  const provider = String(env.AI_PROVIDER || "gemini").toLowerCase();
  if (provider === "demo" || provider === "fake") return fakeAiAdapter({ mode: "ok" });
  if (provider === "gemini") return createGeminiAiAdapter(env);
  const error = "Unsupported AI provider. Set AI_PROVIDER=gemini or AI_PROVIDER=demo.";
  const unavailable = async () => ({ ok: false, status: "not_configured", error });
  return {
    name: provider,
    model: null,
    configured: false,
    analyze: unavailable,
    generateMockQuestions: unavailable,
    evaluateMockAnswer: unavailable,
    generateCoverLetter: unavailable,
    generateCareerFeedback: unavailable,
  };
}