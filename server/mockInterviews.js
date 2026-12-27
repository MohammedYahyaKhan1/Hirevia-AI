import { paginate } from "./pagination.js";
import { ObjectId } from "mongodb";
import { rateLimit } from "express-rate-limit";
import { createAiAdapter } from "./aiAdapter.js";
import { extractResumeText, redactResumeText } from "./resumeText.js";

const VALID_TYPES = ["technical", "hr", "behavioural", "resume", "project"];
const VALID_DIFFICULTIES = ["easy", "medium", "hard"];
const VALID_EXPERIENCE_LEVELS = ["entry", "early-career", "mid", "senior"];
const VALID_INPUT_MODES = ["text", "voice", "voice_edited"];
const RUBRIC_KEYS = ["accuracy", "clarity", "completeness", "relevance", "specificity", "depth"];
const LEGACY_RUBRIC_KEYS = ["clarity", "relevance", "specificity", "depth"];
const SUBMISSION_KEY_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;

function round1(value) {
  return Math.round(value * 10) / 10;
}

export function rubricMean(rubric) {
  if (!rubric || typeof rubric !== "object") return null;
  const scoreKeys = ["accuracy", "clarity", "completeness", "relevance"].every((key) => typeof rubric[key] === "number")
    ? ["accuracy", "clarity", "completeness", "relevance"]
    : LEGACY_RUBRIC_KEYS;
  const values = scoreKeys.map((k) => rubric[k]);
  if (values.some((v) => typeof v !== "number" || !Number.isFinite(v))) return null;
  return round1(values.reduce((sum, v) => sum + v, 0) / scoreKeys.length);
}

export function computeSessionReport(questions) {
  const list = Array.isArray(questions) ? questions : [];
  const answered = list.filter((q) => q.submittedAt);
  const evaluated = answered.filter((q) => q.evaluationStatus === "completed" && q.rubric);
  const unavailableCount = answered.filter((q) => q.evaluationStatus !== "completed").length;

  const criteriaAverages = {};
  const scoredKeys = RUBRIC_KEYS.filter((key) => evaluated.some((q) => typeof q.rubric[key] === "number"));
  for (const key of scoredKeys) {
    criteriaAverages[key] = evaluated.length
      ? round1(evaluated.reduce((sum, q) => sum + q.rubric[key], 0) / evaluated.length)
      : null;
  }

  const overallAverage = evaluated.length
    ? round1(evaluated.reduce((sum, q) => sum + (rubricMean(q.rubric) ?? 0), 0) / evaluated.length)
    : null;
  const overallPercent = overallAverage !== null ? Math.round(overallAverage * 20) : null;

  const ranked = scoredKeys
    .filter((k) => criteriaAverages[k] !== null)
    .map((k) => ({ key: k, average: criteriaAverages[k] }))
    .sort((a, b) => b.average - a.average || a.key.localeCompare(b.key));

  return {
    totalQuestions: list.length,
    answeredCount: answered.length,
    evaluatedCount: evaluated.length,
    unavailableCount,
    overallAverage,
    overallPercent,
    criteriaAverages,
    strengths: ranked.slice(0, 2).map((r) => r.key),
    focusAreas: ranked.slice(-2).reverse().map((r) => r.key),
  };
}

function publicSession(doc) {
  const questions = (doc.questions || []).map((q) => ({
    index: q.index,
    prompt: q.prompt,
    answer: q.answer ?? "",
    inputMode: q.inputMode ?? null,
    submittedAt: q.submittedAt ?? null,
    evaluationStatus: q.evaluationStatus || "pending",
    rubric: q.rubric ?? null,
    rubricScore: q.rubric ? rubricMean(q.rubric) : null,
    feedback: q.feedback ?? null,
    sampleAnswer: q.sampleAnswer ?? null,
    followUpQuestion: q.followUpQuestion ?? null,
    improvements: q.improvements || [],
    aiError: q.aiError ?? null,
  }));
  return {
    id: String(doc._id),
    interviewType: doc.interviewType,
    company: doc.company,
    role: doc.role,
    jobDescription: doc.jobDescription || "",
    difficulty: doc.difficulty,
    experienceLevel: doc.experienceLevel || "early-career",
    questionCount: doc.questionCount,
    documentId: doc.documentId ? String(doc.documentId) : null,
    documentLabel: doc.documentLabel || null,
    documentVersion: doc.documentVersion ?? null,
    state: doc.state,
    currentIndex: doc.currentIndex ?? 0,
    questions,
    report: computeSessionReport(questions),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    completedAt: doc.completedAt || null,
  };
}

function startOfUtcDay(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function installMockInterviews(app, db, { storage, aiAdapter, env = process.env } = {}) {
  const { documents, mockInterviews } = db;
  const adapter = aiAdapter || createAiAdapter(env);
  const dailyQuota = Math.min(Math.max(1, Number(env.AI_DAILY_QUOTA) || 10), 200);
  const base = "/api/mock-interviews";
  const limit = rateLimit({
    windowMs: 60000,
    limit: 30,
    message: { error: "Too many mock interview requests. Wait a minute and try again." },
  });

  async function sessionsToday(ownerId) {
    return mockInterviews.countDocuments({
      ownerId,
      createdAt: { $gte: startOfUtcDay() },
    });
  }

  app.get(base, async (req, res) => {
    const [{ rows:sessions, pagination }, resumes, used] = await Promise.all([
      paginate(mockInterviews, {ownerId:req.ownerId}, req.query, {sort:{updatedAt:-1},fields:["role","targetRole","company"],filterField:"status",size:30}),
      documents.find(
        { ownerId: req.ownerId, type: "resume" },
        { projection: { label: 1, version: 1, originalName: 1, mimeType: 1 } },
      ).sort({ createdAt: -1, version: -1 }).toArray(),
      sessionsToday(req.ownerId),
    ]);
    res.json({
      pagination,
      sessions: sessions.map(publicSession),
      resumes: resumes.map((r) => ({
        id: String(r._id),
        label: r.label,
        version: r.version,
        originalName: r.originalName,
        isExtractable: ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(r.mimeType),
      })),
      quota: { used, limit: dailyQuota, remaining: Math.max(0, dailyQuota - used) },
      provider: { name: adapter.name, model: adapter.model || null, configured: Boolean(adapter.configured) },
    });
  });

  app.get(base + "/:sessionId", async (req, res) => {
    const id = req.params.sessionId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid session ID." });
    const doc = await mockInterviews.findOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!doc) return res.status(404).json({ error: "Mock interview session not found." });
    res.json(publicSession(doc));
  });

  app.post(base, limit, async (req, res) => {
    const body = req.body || {};
    const {
      interviewType,
      company = "",
      role = "",
      jobDescription = "",
      difficulty = "medium",
      experienceLevel = "early-career",
      questionCount = 5,
      documentId = "",
      consentExternalAi = false,
    } = body;

    if (!VALID_TYPES.includes(interviewType)) return res.status(400).json({ error: "Select technical, hr, behavioural, or resume interview." });
    if (typeof company !== "string" || !company.trim() || company.trim().length > 80)
      return res.status(400).json({ error: "Enter a company name (1–80 characters)." });
    if (typeof role !== "string" || !role.trim() || role.trim().length > 100)
      return res.status(400).json({ error: "Enter a role title (1–100 characters)." });
    if (typeof jobDescription !== "string" || jobDescription.length > 10000)
      return res.status(400).json({ error: "Job description must be 10,000 characters or fewer." });
    if (!VALID_DIFFICULTIES.includes(difficulty))
      return res.status(400).json({ error: "Select easy, medium, or hard difficulty." });
    if (!VALID_EXPERIENCE_LEVELS.includes(experienceLevel))
      return res.status(400).json({ error: "Select a valid experience level." });
    if (!Number.isInteger(questionCount) || questionCount < 1 || questionCount > 10)
      return res.status(400).json({ error: "Choose 1 to 10 questions." });
    if (consentExternalAi !== true)
      return res.status(400).json({ error: "Confirm consent before starting an AI mock interview session." });
    if (!adapter.configured) {
      return res.status(503).json({ code: "AI_NOT_CONFIGURED", error: "AI service is not configured. Add AI_API_KEY to the server environment to enable mock interviews." });
    }

    const used = await sessionsToday(req.ownerId);
    if (used >= dailyQuota) {
      return res.status(429).json({ error: `Daily mock interview quota (${dailyQuota}) reached.` });
    }

    let documentDoc = null;
    let redactedResume = "";
    if (documentId) {
      if (typeof documentId !== "string" || !ObjectId.isValid(documentId))
        return res.status(400).json({ error: "Invalid resume document ID." });
      documentDoc = await documents.findOne({ _id: new ObjectId(documentId), ownerId: req.ownerId, type: "resume" });
      if (!documentDoc) return res.status(404).json({ error: "Selected resume version not found." });
      const activeStorage = storage || app.locals.documentStorage;
      if (!activeStorage) return res.status(503).json({ error: "Document storage is unavailable." });
      if (["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(documentDoc.mimeType)) {
        let buf;
        try {
          buf = await activeStorage.get(documentDoc.storageKey);
        } catch {
          return res.status(404).json({ error: "Stored resume file is unavailable." });
        }
        const extracted = await extractResumeText(buf, documentDoc.mimeType);
        if (extracted.scanned) return res.status(422).json({ error: extracted.warning });
        redactedResume = redactResumeText(extracted.text).redactedText.slice(0, 6000);
      }
    }

    const generated = await adapter.generateMockQuestions({
      interviewType,
      company: company.trim(),
      role: role.trim(),
      experienceLevel,
      difficulty,
      questionCount,
      jobDescription: jobDescription.trim(),
      redactedResume,
    });
    if (!generated.ok) {
      const code = generated.status === "timeout" ? 504 : generated.status === "quota" ? 429 : generated.status === "not_configured" ? 503 : 502;
      return res.status(code).json({ code: generated.status.toUpperCase(), error: generated.error });
    }

    const now = new Date();
    const questions = generated.questions.map((prompt, index) => ({
      index,
      prompt,
      answer: "",
      inputMode: null,
      submittedAt: null,
      submissionKey: null,
      evaluationStatus: "pending",
      rubric: null,
      rubricScore: null,
      feedback: null,
      sampleAnswer: null,
      improvements: [],
      aiError: null,
    }));

    const record = {
      _id: new ObjectId(),
      ownerId: req.ownerId,
      interviewType,
      company: company.trim(),
      role: role.trim(),
      experienceLevel,
      jobDescription: jobDescription.trim(),
      difficulty,
      questionCount: questions.length,
      documentId: documentDoc?._id || null,
      documentLabel: documentDoc?.label || null,
      documentVersion: documentDoc?.version ?? null,
      state: "in_progress",
      currentIndex: 0,
      questions,
      report: computeSessionReport(questions),
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    await mockInterviews.insertOne(record);
    res.status(201).json(publicSession(record));
  });

  app.post(base + "/:sessionId/questions/:qIndex/answer", limit, async (req, res) => {
    const id = req.params.sessionId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid session ID." });
    const qIndex = Number(req.params.qIndex);
    if (!Number.isInteger(qIndex) || qIndex < 0 || qIndex >= 10)
      return res.status(400).json({ error: "Invalid question index." });

    const { answer, inputMode = "text", submissionKey } = req.body || {};
    if (typeof answer !== "string" || !answer.trim() || answer.length > 5000)
      return res.status(400).json({ error: "Enter an answer between 1 and 5,000 characters." });
    if (!VALID_INPUT_MODES.includes(inputMode))
      return res.status(400).json({ error: "Invalid input mode." });
    if (submissionKey !== undefined && (typeof submissionKey !== "string" || !SUBMISSION_KEY_PATTERN.test(submissionKey)))
      return res.status(400).json({ error: "Invalid submission key." });

    const objId = new ObjectId(id);
    const existing = await mockInterviews.findOne({ _id: objId, ownerId: req.ownerId });
    if (!existing) return res.status(404).json({ error: "Mock interview session not found." });
    const q = existing.questions?.[qIndex];
    if (!q) return res.status(404).json({ error: "Question not found." });

    // Duplicate submission protection
    if (q.submittedAt) {
      if (submissionKey && q.submissionKey === submissionKey) {
        return res.status(200).json({ duplicate: true, session: publicSession(existing) });
      }
      return res.status(409).json({
        code: "ALREADY_SUBMITTED",
        error: "This question has already been submitted.",
      });
    }

    // Atomically claim this question slot before calling AI so concurrent retries cannot double-evaluate.
    const now = new Date();
    const claimKey = submissionKey || ("auto-" + new ObjectId());
    const claimed = await mockInterviews.findOneAndUpdate(
      {
        _id: objId,
        ownerId: req.ownerId,
        state: "in_progress",
        [`questions.${qIndex}.submittedAt`]: null,
      },
      {
        $set: {
          [`questions.${qIndex}.answer`]: answer.trim(),
          [`questions.${qIndex}.inputMode`]: inputMode,
          [`questions.${qIndex}.submittedAt`]: now,
          [`questions.${qIndex}.submissionKey`]: claimKey,
          updatedAt: now,
        },
      },
      { returnDocument: "after" },
    );
    if (!claimed) {
      const latest = await mockInterviews.findOne({ _id: objId, ownerId: req.ownerId });
      if (submissionKey && latest?.questions?.[qIndex]?.submissionKey === submissionKey) {
        return res.status(200).json({ duplicate: true, session: publicSession(latest) });
      }
      return res.status(409).json({ code: "ALREADY_SUBMITTED", error: "This question has already been submitted." });
    }

    const evalOutcome = await adapter.evaluateMockAnswer({
      interviewType: existing.interviewType,
      question: q.prompt,
      answer: answer.trim(),
      difficulty: existing.difficulty,
      company: existing.company,
      role: existing.role,
    });

    const evalFields = evalOutcome.ok
      ? {
          [`questions.${qIndex}.evaluationStatus`]: "completed",
          [`questions.${qIndex}.rubric`]: evalOutcome.evaluation.rubric,
          [`questions.${qIndex}.rubricScore`]: rubricMean(evalOutcome.evaluation.rubric),
          [`questions.${qIndex}.feedback`]: evalOutcome.evaluation.feedback,
          [`questions.${qIndex}.sampleAnswer`]: evalOutcome.evaluation.sampleAnswer,
          [`questions.${qIndex}.followUpQuestion`]: evalOutcome.evaluation.followUpQuestion || null,
          [`questions.${qIndex}.improvements`]: evalOutcome.evaluation.improvements,
          [`questions.${qIndex}.aiError`]: null,
        }
      : {
          [`questions.${qIndex}.evaluationStatus`]: evalOutcome.status === "malformed" ? "malformed" : "unavailable",
          [`questions.${qIndex}.rubric`]: null,
          [`questions.${qIndex}.rubricScore`]: null,
          [`questions.${qIndex}.feedback`]: null,
          [`questions.${qIndex}.sampleAnswer`]: null,
          [`questions.${qIndex}.improvements`]: [],
          [`questions.${qIndex}.aiError`]: evalOutcome.error,
        };

    const refreshed = await mockInterviews.findOneAndUpdate(
      { _id: objId, ownerId: req.ownerId },
      { $set: { ...evalFields, updatedAt: new Date() } },
      { returnDocument: "after" },
    );

    const nextUnanswered = refreshed.questions.findIndex((item) => !item.submittedAt);
    const done = nextUnanswered === -1;
    const report = computeSessionReport(refreshed.questions);
    const finalized = await mockInterviews.findOneAndUpdate(
      { _id: objId, ownerId: req.ownerId },
      {
        $set: {
          currentIndex: done ? refreshed.questions.length : nextUnanswered,
          state: done ? "completed" : "in_progress",
          report,
          ...(done ? { completedAt: new Date() } : {}),
          updatedAt: new Date(),
        },
      },
      { returnDocument: "after" },
    );

    res.status(200).json({ duplicate: false, session: publicSession(finalized) });
  });

  app.post(base + "/:sessionId/complete", async (req, res) => {
    const id = req.params.sessionId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid session ID." });
    const existing = await mockInterviews.findOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!existing) return res.status(404).json({ error: "Mock interview session not found." });
    const report = computeSessionReport(existing.questions);
    const updated = await mockInterviews.findOneAndUpdate(
      { _id: existing._id, ownerId: req.ownerId },
      { $set: { state: "completed", report, completedAt: existing.completedAt || new Date(), updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    res.json(publicSession(updated));
  });

  app.delete(base + "/:sessionId", async (req, res) => {
    const id = req.params.sessionId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid session ID." });
    const result = await mockInterviews.deleteOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!result.deletedCount) return res.status(404).json({ error: "Mock interview session not found." });
    res.sendStatus(204);
  });
}
