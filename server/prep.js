import { ObjectId } from "mongodb";
import { PREP_TOPICS, QUESTION_BANK, QUESTION_BY_ID, VALID_TOPIC_KEYS, sanitizeQuestion } from "./prepBank.js";

function gradeAttempt(attempt) {
  const answers = attempt.answers || {};
  const byTopicMap = new Map();
  let correct = 0;
  let answered = 0;

  for (const qId of attempt.questionIds || []) {
    const q = QUESTION_BY_ID.get(qId);
    if (!q) continue;
    if (!byTopicMap.has(q.topic)) {
      byTopicMap.set(q.topic, { topic: q.topic, total: 0, correct: 0, answered: 0 });
    }
    const bucket = byTopicMap.get(q.topic);
    bucket.total++;
    const selected = answers[qId];
    if (Number.isInteger(selected)) {
      answered++;
      bucket.answered++;
      if (selected === q.correctIndex) {
        correct++;
        bucket.correct++;
      }
    }
  }

  const total = (attempt.questionIds || []).length;
  const byTopic = [...byTopicMap.values()]
    .map((b) => ({
      ...b,
      accuracyPercent: b.total > 0 ? Math.round((b.correct / b.total) * 100) : 0,
    }))
    .sort((a, b) => a.topic.localeCompare(b.topic));

  return {
    total,
    answered,
    correct,
    accuracyPercent: total > 0 ? Math.round((correct / total) * 100) : 0,
    byTopic,
  };
}

function publicAttempt(attempt, now = new Date()) {
  const finished = attempt.state !== "in_progress";
  const questions = (attempt.questionIds || [])
    .map((id) => QUESTION_BY_ID.get(id))
    .filter(Boolean)
    .map((q) => sanitizeQuestion(q, { revealAnswer: finished }));

  return {
    id: String(attempt._id),
    mode: attempt.mode,
    topics: attempt.topics || [],
    state: attempt.state,
    durationSeconds: attempt.durationSeconds,
    startedAt: attempt.startedAt,
    deadlineAt: attempt.deadlineAt,
    remainingSeconds: finished
      ? 0
      : Math.max(0, Math.ceil((new Date(attempt.deadlineAt).getTime() - now.getTime()) / 1000)),
    submittedAt: attempt.submittedAt || null,
    answers: attempt.answers || {},
    questions,
    result: finished ? (attempt.result || gradeAttempt(attempt)) : null,
  };
}

export function installPrep(app, db, { clock = () => new Date() } = {}) {
  const { prepAttempts, prepBookmarks, prepPractice } = db;
  const base = "/api/prep";

  async function finalizeIfExpired(attempt) {
    const now = clock();
    if (attempt.state !== "in_progress") return attempt;
    if (now.getTime() <= new Date(attempt.deadlineAt).getTime()) return attempt;
    const result = gradeAttempt(attempt);
    const updated = await prepAttempts.findOneAndUpdate(
      { _id: attempt._id, ownerId: attempt.ownerId, state: "in_progress" },
      { $set: { state: "timed_out", submittedAt: now, result } },
      { returnDocument: "after" },
    );
    return updated || (await prepAttempts.findOne({ _id: attempt._id, ownerId: attempt.ownerId }));
  }

  async function computeTopicProgress(ownerId) {
    const [practiceRows, finishedTests] = await Promise.all([
      prepPractice.find({ ownerId }).toArray(),
      prepAttempts.find({ ownerId, state: { $in: ["submitted", "timed_out"] } }).toArray(),
    ]);

    const stats = new Map(
      PREP_TOPICS.map((t) => [t.key, { topic: t.key, label: t.label, practiced: 0, practiceCorrect: 0, testQuestions: 0, testCorrect: 0 }]),
    );
    for (const p of practiceRows) {
      const s = stats.get(p.topic);
      if (!s) continue;
      s.practiced++;
      if (p.correct) s.practiceCorrect++;
    }
    for (const test of finishedTests) {
      const res = test.result || gradeAttempt(test);
      for (const b of res.byTopic || []) {
        const s = stats.get(b.topic);
        if (!s) continue;
        s.testQuestions += b.total;
        s.testCorrect += b.correct;
      }
    }
    return [...stats.values()].map((s) => {
      const total = s.practiced + s.testQuestions;
      const correct = s.practiceCorrect + s.testCorrect;
      return { ...s, total, correct, accuracyPercent: total > 0 ? Math.round((correct / total) * 100) : null };
    });
  }

  app.get(base, async (req, res) => {
    const now = clock();
    const { topic = "", difficulty = "", bookmarked = "" } = req.query;
    const [bookmarkRows, practiceRows, attempts, progress] = await Promise.all([
      prepBookmarks.find({ ownerId: req.ownerId }).toArray(),
      prepPractice.find({ ownerId: req.ownerId }).toArray(),
      prepAttempts.find({ ownerId: req.ownerId }).sort({ startedAt: -1 }).limit(20).toArray(),
      computeTopicProgress(req.ownerId),
    ]);

    const bookmarkedSet = new Set(bookmarkRows.map((b) => b.questionId));
    const practiceMap = new Map(practiceRows.map((p) => [p.questionId, p]));

    const finalizedAttempts = [];
    for (const a of attempts) {
      finalizedAttempts.push(await finalizeIfExpired(a));
    }
    const activeDoc = finalizedAttempts.find((a) => a.state === "in_progress") || null;
    const recentDocs = finalizedAttempts.filter((a) => a.state !== "in_progress");

    const questions = QUESTION_BANK.filter((q) => {
      if (topic && q.topic !== topic) return false;
      if (difficulty && q.difficulty !== difficulty) return false;
      if ((bookmarked === "1" || bookmarked === "true") && !bookmarkedSet.has(q.id)) return false;
      return true;
    }).map((q) => {
      const practiced = practiceMap.get(q.id);
      return {
        ...sanitizeQuestion(q, { revealAnswer: Boolean(practiced) }),
        bookmarked: bookmarkedSet.has(q.id),
        practiced: practiced
          ? { selectedIndex: practiced.selectedIndex, correct: practiced.correct, answeredAt: practiced.answeredAt }
          : null,
      };
    });

    res.json({
      topics: PREP_TOPICS,
      questions,
      progress,
      activeAttempt: activeDoc ? publicAttempt(activeDoc, now) : null,
      recentAttempts: recentDocs.map((a) => publicAttempt(a, now)),
    });
  });

  app.post(base + "/questions/:qId/bookmark", async (req, res) => {
    const q = QUESTION_BY_ID.get(req.params.qId);
    if (!q) return res.status(404).json({ error: "Question not found." });
    await prepBookmarks.updateOne(
      { ownerId: req.ownerId, questionId: q.id },
      { $setOnInsert: { _id: new ObjectId(), ownerId: req.ownerId, questionId: q.id, createdAt: clock() } },
      { upsert: true },
    );
    res.status(201).json({ bookmarked: true });
  });

  app.delete(base + "/questions/:qId/bookmark", async (req, res) => {
    await prepBookmarks.deleteOne({ ownerId: req.ownerId, questionId: req.params.qId });
    res.sendStatus(204);
  });

  app.post(base + "/questions/:qId/practice", async (req, res) => {
    const q = QUESTION_BY_ID.get(req.params.qId);
    if (!q) return res.status(404).json({ error: "Question not found." });
    const selectedIndex = req.body?.selectedIndex;
    if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= q.options.length) {
      return res.status(400).json({ error: "Select a valid option." });
    }
    const correct = selectedIndex === q.correctIndex;
    await prepPractice.updateOne(
      { ownerId: req.ownerId, questionId: q.id },
      {
        $set: { topic: q.topic, selectedIndex, correct, answeredAt: clock() },
        $setOnInsert: { _id: new ObjectId(), ownerId: req.ownerId, questionId: q.id },
      },
      { upsert: true },
    );
    res.json({ correct, correctIndex: q.correctIndex, explanation: q.explanation });
  });

  app.post(base + "/tests", async (req, res) => {
    const body = req.body || {};
    const rawTopics = Array.isArray(body.topics) && body.topics.length ? body.topics : VALID_TOPIC_KEYS;
    if (rawTopics.some((t) => !VALID_TOPIC_KEYS.includes(t))) {
      return res.status(400).json({ error: "Invalid topic selected." });
    }
    const topics = [...new Set(rawTopics)];
    const pool = QUESTION_BANK.filter((q) => topics.includes(q.topic));
    if (!pool.length) return res.status(400).json({ error: "No questions available for selected topics." });

    const count = body.questionCount === undefined ? Math.min(10, pool.length) : Number(body.questionCount);
    if (!Number.isInteger(count) || count < 1 || count > pool.length) {
      return res.status(400).json({ error: `Choose 1 to ${pool.length} questions.` });
    }
    const durationMinutes = body.durationMinutes === undefined ? 10 : Number(body.durationMinutes);
    if (!Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > 120) {
      return res.status(400).json({ error: "Duration must be between 1 and 120 minutes." });
    }

    const questionIds = pool.slice(0, count).map((q) => q.id);
    const now = clock();
    const durationSeconds = Math.round(durationMinutes * 60);
    const record = {
      _id: new ObjectId(),
      ownerId: req.ownerId,
      mode: "timed",
      topics,
      questionIds,
      answers: {},
      durationSeconds,
      startedAt: now,
      deadlineAt: new Date(now.getTime() + durationSeconds * 1000),
      submittedAt: null,
      state: "in_progress",
      result: null,
    };
    await prepAttempts.insertOne(record);
    // Active test response strictly omits correctIndex and explanation!
    res.status(201).json(publicAttempt(record, now));
  });

  app.get(base + "/tests/:attemptId", async (req, res) => {
    const id = req.params.attemptId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid test attempt ID." });
    const doc = await prepAttempts.findOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!doc) return res.status(404).json({ error: "Test attempt not found." });
    const finalized = await finalizeIfExpired(doc);
    res.json(publicAttempt(finalized, clock()));
  });

  app.put(base + "/tests/:attemptId/answers", async (req, res) => {
    const id = req.params.attemptId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid test attempt ID." });
    const { questionId, selectedIndex } = req.body || {};
    const q = QUESTION_BY_ID.get(questionId);
    if (!q || !Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= q.options.length) {
      return res.status(400).json({ error: "Provide a valid question ID and option index." });
    }
    const objId = new ObjectId(id);
    const doc = await prepAttempts.findOne({ _id: objId, ownerId: req.ownerId });
    if (!doc) return res.status(404).json({ error: "Test attempt not found." });
    if (!doc.questionIds.includes(questionId)) return res.status(400).json({ error: "Question is not part of this test." });

    const checked = await finalizeIfExpired(doc);
    if (checked.state === "timed_out") {
      return res.status(409).json({
        code: "TIME_EXPIRED",
        error: "Test time has expired. Your saved answers have been finalized.",
        attempt: publicAttempt(checked, clock()),
      });
    }
    if (checked.state === "submitted") {
      return res.status(409).json({ code: "ALREADY_SUBMITTED", error: "This test has already been submitted." });
    }

    const updated = await prepAttempts.findOneAndUpdate(
      { _id: objId, ownerId: req.ownerId, state: "in_progress" },
      { $set: { [`answers.${questionId}`]: selectedIndex } },
      { returnDocument: "after" },
    );
    res.json(publicAttempt(updated, clock()));
  });

  app.post(base + "/tests/:attemptId/submit", async (req, res) => {
    const id = req.params.attemptId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid test attempt ID." });
    const objId = new ObjectId(id);
    const doc = await prepAttempts.findOne({ _id: objId, ownerId: req.ownerId });
    if (!doc) return res.status(404).json({ error: "Test attempt not found." });

    if (doc.state !== "in_progress") {
      return res.status(200).json({ duplicate: true, attempt: publicAttempt(doc, clock()) });
    }

    const now = clock();
    const expired = now.getTime() > new Date(doc.deadlineAt).getTime();
    const finalState = expired ? "timed_out" : "submitted";
    const result = gradeAttempt(doc);
    const updated = await prepAttempts.findOneAndUpdate(
      { _id: objId, ownerId: req.ownerId, state: "in_progress" },
      { $set: { state: finalState, submittedAt: now, result } },
      { returnDocument: "after" },
    );
    if (!updated) {
      const raced = await prepAttempts.findOne({ _id: objId, ownerId: req.ownerId });
      return res.status(200).json({ duplicate: true, attempt: publicAttempt(raced, now) });
    }
    res.status(200).json({ duplicate: false, attempt: publicAttempt(updated, now) });
  });
}
