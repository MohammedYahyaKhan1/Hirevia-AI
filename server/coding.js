import { paginate } from "./pagination.js";
import { ObjectId } from "mongodb";
import { rateLimit } from "express-rate-limit";
import {
  CODING_CATEGORIES,
  CODING_PROBLEMS,
  SUPPORTED_LANGUAGES,
  publicProblem,
} from "./codingProblems.js";
import { httpCodeRunner } from "./codeRunner.js";

const RESULT_STATUSES = new Set([
  "Accepted",
  "Wrong Answer",
  "Compilation Error",
  "Runtime Error",
  "Time Limit Exceeded",
  "Memory Limit Exceeded",
  "Executed",
]);
const PROBLEM_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function publicCaseResults(rawResults, testCases, { includeOutput = true } = {}) {
  return testCases.map((testCase, index) => {
    const result = rawResults[index];
    const status = RESULT_STATUSES.has(result.status) ? result.status : "Runtime Error";
    if (testCase.hidden) {
      return { index, hidden: true, status, passed: status === "Accepted" };
    }
    return {
      index,
      hidden: false,
      status,
      passed: status === "Accepted",
      input: testCase.input,
      expected: testCase.expected ?? null,
      actual: includeOutput && typeof result.actual === "string" ? result.actual.slice(0, 5000) : null,
      actualTruncated: includeOutput && result.actualTruncated === true,
    };
  });
}

function publicSubmission(doc) {
  return {
    id: String(doc._id),
    problemId: doc.problemId,
    language: doc.language,
    code: doc.code,
    verdict: doc.verdict,
    passedCount: doc.passedCount,
    totalCount: doc.totalCount,
    results: doc.results || [],
    runnerName: doc.runnerName,
    runtimeMs: doc.runtimeMs ?? null,
    memoryBytes: doc.memoryBytes ?? null,
    error: doc.error || null,
    createdAt: doc.createdAt,
  };
}

function validTestCases(value, { minimum = 1, maximum = 100 } = {}) {
  return Array.isArray(value)
    && value.length >= minimum
    && value.length <= maximum
    && value.every((testCase) => testCase
      && typeof testCase.input === "string"
      && testCase.input.length <= 5000
      && typeof testCase.expected === "string"
      && testCase.expected.length <= 5000);
}

function normalizeProblem(body, id = body?.id) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Enter coding problem details." };
  }
  if (Buffer.byteLength(JSON.stringify(body), "utf8") > 15000) {
    return { error: "Problem data must be no larger than 15,000 bytes." };
  }
  if (typeof id !== "string" || !PROBLEM_ID.test(id) || id.length > 80) {
    return { error: "Problem ID must use lowercase letters, numbers, and hyphens." };
  }
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  if (!title || title.length > 120 || !description || description.length > 5000) {
    return { error: "Enter a title (up to 120 characters) and description (up to 5,000 characters)." };
  }
  if (!["easy", "medium", "hard"].includes(body.difficulty)) {
    return { error: "Choose an Easy, Medium, or Hard difficulty." };
  }
  if (!CODING_CATEGORIES.includes(body.category)) {
    return { error: "Choose a supported problem category." };
  }
  if (!Array.isArray(body.constraints) || body.constraints.length > 20
    || !body.constraints.every((item) => typeof item === "string" && item.trim() && item.length <= 300)) {
    return { error: "Enter up to 20 constraints, each no longer than 300 characters." };
  }
  if (!Array.isArray(body.examples) || body.examples.length < 1 || body.examples.length > 10
    || !body.examples.every((item) => item && typeof item.input === "string" && typeof item.output === "string"
      && item.input.length <= 2000 && item.output.length <= 2000)) {
    return { error: "Enter up to 10 valid examples." };
  }
  const starterCode = {};
  for (const language of SUPPORTED_LANGUAGES) {
    if (typeof body.starterCode?.[language] !== "string" || !body.starterCode[language].trim()
      || body.starterCode[language].length > 10000) {
      return { error: `Provide non-empty starter code (up to 10,000 characters) for ${language}.` };
    }
    starterCode[language] = body.starterCode[language];
  }
  if (!validTestCases(body.sampleTests, { maximum: 10 })) {
    return { error: "Provide 1–10 valid public test cases." };
  }
  if (!validTestCases(body.hiddenTests, { maximum: 10 })) {
    return { error: "Provide 1–10 valid hidden test cases." };
  }
  return {
    value: {
      id,
      title,
      difficulty: body.difficulty,
      category: body.category,
      description,
      constraints: body.constraints.map((item) => item.trim()),
      examples: body.examples.map(({ input, output }) => ({ input, output })),
      starterCode,
      sampleTests: body.sampleTests.map(({ input, expected }) => ({ input, expected })),
      hiddenTests: body.hiddenTests.map(({ input, expected }) => ({ input, expected })),
    },
  };
}

export function installCoding(app, db, { codeRunner, env = process.env } = {}) {
  const { codingSubmissions, codingProblems, memberships } = db;
  const runner = codeRunner || httpCodeRunner(env);
  const base = "/api/coding";
  const execLimit = rateLimit({
    windowMs: 60000,
    limit: 20,
    message: { error: "Too many code executions. Wait a minute and try again." },
  });
  const seeded = Promise.all(CODING_PROBLEMS.map((problem) => codingProblems.updateOne(
    { id: problem.id },
    { $setOnInsert: { ...problem, createdAt: new Date(), updatedAt: new Date() } },
    { upsert: true },
  )));

  async function requireAdmin(req, res, next) {
    const membership = await memberships.findOne({
      userId: req.ownerId,
      institutionId: null,
      role: "admin",
      status: "active",
    }, { projection: { _id: 1 } });
    if (!membership) return res.status(403).json({ error: "Platform administrator access is required." });
    next();
  }

  async function ownerProgress(ownerId) {
    const [aggregate = {}] = await codingSubmissions.aggregate([
      { $match: { ownerId } },
      {
        $facet: {
          summary: [{
            $group: {
              _id: null,
              totalSubmissions: { $sum: 1 },
              acceptedSubmissions: { $sum: { $cond: [{ $eq: ["$verdict", "Accepted"] }, 1, 0] } },
            },
          }],
          problems: [{
            $group: {
              _id: "$problemId",
              solved: { $max: { $cond: [{ $eq: ["$verdict", "Accepted"] }, 1, 0] } },
            },
          }],
          languages: [{ $group: { _id: "$language", count: { $sum: 1 } } }],
          activity: [
            { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
            { $sort: { _id: -1 } },
            { $limit: 30 },
          ],
        },
      },
    ]).toArray();
    const summary = aggregate.summary?.[0] || { totalSubmissions: 0, acceptedSubmissions: 0 };
    const solvedIds = (aggregate.problems || []).filter((item) => item.solved).map((item) => item._id);
    const attemptedIds = (aggregate.problems || []).map((item) => item._id);
    return {
      solvedCount: solvedIds.length,
      attemptedCount: attemptedIds.length,
      totalSubmissions: summary.totalSubmissions,
      acceptedSubmissions: summary.acceptedSubmissions,
      acceptanceRate: summary.totalSubmissions
        ? Math.round(summary.acceptedSubmissions * 100 / summary.totalSubmissions)
        : 0,
      languageUsage: Object.fromEntries((aggregate.languages || []).map((item) => [item._id, item.count])),
      activity: Object.fromEntries((aggregate.activity || []).map((item) => [item._id, item.count])),
      solvedIds,
      attemptedIds,
    };
  }

  async function validateExecBody(body) {
    const { problemId, language, code } = body || {};
    const problem = typeof problemId === "string" ? await codingProblems.findOne({ id: problemId }) : null;
    if (!problem) return { error: "Select a valid coding problem." };
    if (!SUPPORTED_LANGUAGES.includes(language)) return { error: "Choose a supported programming language." };
    if (typeof code !== "string" || !code.trim() || code.length > 10000) {
      return { error: "Enter code between 1 and 10,000 characters." };
    }
    return { problem, language, code };
  }

  async function runTests({ language, code, testCases, problem }, res) {
    let outcome;
    try {
      outcome = await runner.execute({ language, code, testCases, problem });
    } catch {
      outcome = null;
    }
    const valid = outcome?.ok === true
      && Array.isArray(outcome.results)
      && outcome.results.length === testCases.length
      && outcome.results.every((result, index) => result && result.index === index
        && RESULT_STATUSES.has(result.status) && typeof result.passed === "boolean");
    if (!valid) {
      return res.status(503).json({
        verdict: "Execution Service Error",
        error: outcome?.error || "The isolated execution service is unavailable or returned an invalid response.",
        runnerName: runner.name,
      });
    }
    const priority = [
      "Compilation Error",
      "Memory Limit Exceeded",
      "Time Limit Exceeded",
      "Runtime Error",
    ];
    const results = outcome.results.map((result) => ({
      ...result,
      passed: result.status === "Accepted" && result.passed,
    }));
    const verdict = priority.find((candidate) => results.some((result) => result.status === candidate))
      || (results.every((result) => result.status === "Executed")
        ? "Executed"
        : results.every((result) => result.passed) ? "Accepted" : "Wrong Answer");
    return { outcome: { ...outcome, results, verdict } };
  }

  app.get(base + "/admin/problems", requireAdmin, async (_req, res) => {
    await seeded;
    const problems = await codingProblems.find({}).sort({ title: 1 }).toArray();
    res.json({
      items: problems.map(({ _id, createdAt, updatedAt, ...problem }) => problem),
      categories: CODING_CATEGORIES,
      languages: SUPPORTED_LANGUAGES,
    });
  });

  app.post(base + "/admin/problems", requireAdmin, async (req, res) => {
    await seeded;
    const parsed = normalizeProblem(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const now = new Date();
    try {
      await codingProblems.insertOne({ ...parsed.value, createdAt: now, updatedAt: now });
    } catch (error) {
      if (error?.code === 11000) return res.status(409).json({ error: "A problem with that ID already exists." });
      throw error;
    }
    res.status(201).json({ item: parsed.value });
  });

  app.put(base + "/admin/problems/:problemId", requireAdmin, async (req, res) => {
    await seeded;
    const parsed = normalizeProblem(req.body, req.params.problemId);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const result = await codingProblems.updateOne(
      { id: req.params.problemId },
      { $set: { ...parsed.value, updatedAt: new Date() } },
    );
    if (!result.matchedCount) return res.status(404).json({ error: "Coding problem not found." });
    res.json({ item: parsed.value });
  });

  app.delete(base + "/admin/problems/:problemId", requireAdmin, async (req, res) => {
    await seeded;
    const result = await codingProblems.deleteOne({ id: req.params.problemId });
    if (!result.deletedCount) return res.status(404).json({ error: "Coding problem not found." });
    res.status(204).end();
  });

  app.get(base + "/progress", async (req, res) => {
    res.set("Cache-Control", "no-store").json(await ownerProgress(req.ownerId));
  });

  app.get(base + "/submissions", async (req, res) => {
    const filter = { ownerId: req.ownerId };
    if (typeof req.query.problemId === "string" && req.query.problemId) {
      filter.problemId = req.query.problemId;
    }
    const { rows:subs, pagination } = await paginate(codingSubmissions,filter,req.query,
      {sort:{createdAt:-1},fields:["problemId","language"],filterField:"verdict",size:50,projection:req.query.compact==="1"?{code:0,results:0,error:0}:undefined});
    res.set("Cache-Control", "no-store").json({ pagination, items: subs.map(publicSubmission) });
  });

  app.get(base + "/submissions/:submissionId", async (req,res)=>{
    const id=req.params.submissionId;
    const row=ObjectId.isValid(id) && await codingSubmissions.findOne({_id:new ObjectId(id),ownerId:req.ownerId});
    if(!row) return res.status(404).json({error:"Submission unavailable."});
    res.json(publicSubmission(row));
  });

  app.get(base, async (req, res) => {
    await seeded;
    const [progress, adminMembership] = await Promise.all([
      ownerProgress(req.ownerId),
      memberships.findOne({
        userId: req.ownerId,
        institutionId: null,
        role: "admin",
        status: "active",
      }, { projection: { _id: 1 } }),
    ]);
    const statuses = new Map([
      ...progress.attemptedIds.map((id) => [id, "attempted"]),
      ...progress.solvedIds.map((id) => [id, "solved"]),
    ]);
    const query = {};
    if (["easy", "medium", "hard"].includes(req.query.difficulty)) query.difficulty = req.query.difficulty;
    if (CODING_CATEGORIES.includes(req.query.category)) query.category = req.query.category;
    let problems = await codingProblems.find(query).sort({ difficulty: 1, title: 1 }).toArray();
    const difficultyOrder = { easy: 0, medium: 1, hard: 2 };
    problems.sort((left, right) => difficultyOrder[left.difficulty] - difficultyOrder[right.difficulty]
      || left.title.localeCompare(right.title));
    if (["solved", "attempted", "unsolved"].includes(req.query.status)) {
      problems = problems.filter((problem) => (statuses.get(problem.id) || "unsolved") === req.query.status);
    }
    const {rows:submissions,pagination} = await paginate(codingSubmissions,{ownerId:req.ownerId},
      {page:req.query.historyPage,limit:req.query.historyLimit},{sort:{createdAt:-1},size:30,projection:req.query.compact==="1"?{code:0,results:0,error:0}:undefined});
    res.set("Cache-Control", "no-store").json({
      runner: { name: runner.name, configured: runner.configured === true, warning: runner.warning || null },
      isAdmin: Boolean(adminMembership),
      languages: SUPPORTED_LANGUAGES,
      categories: CODING_CATEGORIES,
      problems: problems.map((problem) => publicProblem(problem, { status: statuses.get(problem.id) })),
      pagination, submissions: submissions.map(publicSubmission),
      progress,
    });
  });

  app.post(base + "/run", execLimit, async (req, res) => {
    await seeded;
    const parsed = await validateExecBody(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const input = req.body.input === undefined ? "" : req.body.input;
    if (typeof input !== "string" || input.length > 5000) {
      return res.status(400).json({ error: "Custom input must be no longer than 5,000 characters." });
    }
    const testCases = [{ input, expected: null, hidden: false }];
    const executed = await runTests({ ...parsed, testCases }, res);
    if (!executed?.outcome) return;
    const { outcome } = executed;
    const result = publicCaseResults(outcome.results, testCases)[0];
    res.json({
      verdict: outcome.verdict,
      error: outcome.error || null,
      results: [result],
      runnerName: runner.name,
      runtimeMs: outcome.runtimeMs ?? null,
      memoryBytes: outcome.memoryBytes ?? null,
    });
  });

  app.post(base + "/samples", execLimit, async (req, res) => {
    await seeded;
    const parsed = await validateExecBody(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const testCases = parsed.problem.sampleTests.map((test) => ({ ...test, hidden: false }));
    const executed = await runTests({ ...parsed, testCases }, res);
    if (!executed?.outcome) return;
    const { outcome } = executed;
    res.json({
      verdict: outcome.verdict,
      error: outcome.error || null,
      passedCount: outcome.results.filter((result) => result.passed).length,
      totalCount: testCases.length,
      results: publicCaseResults(outcome.results, testCases),
      runnerName: runner.name,
      runtimeMs: outcome.runtimeMs ?? null,
      memoryBytes: outcome.memoryBytes ?? null,
    });
  });

  app.post(base + "/submit", execLimit, async (req, res) => {
    await seeded;
    const parsed = await validateExecBody(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const testCases = [
      ...parsed.problem.sampleTests.map((test) => ({ ...test, hidden: false })),
      ...parsed.problem.hiddenTests.map((test) => ({ ...test, hidden: true })),
    ];
    const executed = await runTests({ ...parsed, testCases }, res);
    if (!executed?.outcome) return;
    const { outcome } = executed;
    const results = publicCaseResults(outcome.results, testCases);
    const passedCount = outcome.results.filter((result) => result.passed).length;
    const record = {
      _id: new ObjectId(),
      ownerId: req.ownerId,
      problemId: parsed.problem.id,
      language: parsed.language,
      code: parsed.code,
      verdict: outcome.verdict,
      passedCount,
      totalCount: results.length,
      results,
      runnerName: runner.name,
      runtimeMs: outcome.runtimeMs ?? null,
      memoryBytes: outcome.memoryBytes ?? null,
      error: outcome.error || null,
      createdAt: new Date(),
    };
    await codingSubmissions.insertOne(record);
    res.status(201).json(publicSubmission(record));
  });
}
