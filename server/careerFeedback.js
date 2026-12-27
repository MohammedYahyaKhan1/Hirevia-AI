import { paginate } from "./pagination.js";
import { ObjectId } from "mongodb";
import { rateLimit } from "express-rate-limit";
import { analyzeSkillGaps, ROLE_PRESETS } from "./skillGap.js";
import { createAiAdapter } from "./aiAdapter.js";
import { redactResumeText } from "./resumeText.js";

function startOfUtcDay(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function publicFeedback(doc) {
  return {
    id: String(doc._id),
    targetRole: doc.targetRole,
    feedback: doc.feedback,
    context: doc.context,
    createdAt: doc.createdAt,
  };
}

export function installCareerFeedback(app, db, { aiAdapter, env = process.env } = {}) {
  const adapter = aiAdapter || createAiAdapter(env);
  const { applications, careerFeedback, mockInterviews, savedJobDescriptions } = db;
  const base = "/api/career-feedback";
  const dailyQuota = Math.min(Math.max(1, Number(env.AI_DAILY_QUOTA) || 10), 200);
  const limit = rateLimit({
    windowMs: 60000,
    limit: 5,
    message: { error: "Too many career feedback requests. Wait a minute and try again." },
  });

  async function buildContext(ownerId, user, targetRole) {
    const [applicationRows, interviewRows, savedDescriptions, used] = await Promise.all([
      applications.find(
        { ownerId },
        { projection: { company: 1, role: 1, stage: 1, createdAt: 1, updatedAt: 1 } },
      ).sort({ updatedAt: -1 }).limit(30).toArray(),
      mockInterviews.find(
        { ownerId },
        { projection: { company: 1, role: 1, interviewType: 1, difficulty: 1, state: 1, report: 1, completedAt: 1 } },
      ).sort({ updatedAt: -1 }).limit(20).toArray(),
      savedJobDescriptions.find({ ownerId }).sort({ updatedAt: -1 }).limit(10).toArray(),
      careerFeedback.countDocuments({ ownerId, createdAt: { $gte: startOfUtcDay() } }),
    ]);

    const sources = savedDescriptions.map((item) => ({
      name: item.title,
      text: String(item.text || "").slice(0, 4000),
    }));
    if (targetRole && ROLE_PRESETS[targetRole]) {
      sources.unshift({ name: targetRole + " (role preset)", preset: ROLE_PRESETS[targetRole] });
    }
    const skillGaps = analyzeSkillGaps({
      profileSkills: Array.isArray(user.profile?.skills) ? user.profile.skills : [],
      verifiedRecords: Array.isArray(user.verifiedRecords) ? user.verifiedRecords : [],
      sources,
    });

    const contextPreview = {
      profile: {
        experience: redactResumeText(String(user.profile?.experience || "").slice(0, 2000)).redactedText,
        selfReportedSkills: (user.profile?.skills || []).slice(0, 40),
        verifiedSkills: skillGaps.verifiedSkills.map((item) => item.label),
      },
      applications: applicationRows.map((item) => ({
        company: item.company,
        role: item.role,
        stage: item.stage,
        updatedAt: item.updatedAt,
      })),
      interviews: interviewRows.map((item) => ({
        company: item.company,
        role: item.role,
        type: item.interviewType,
        difficulty: item.difficulty,
        state: item.state,
        report: item.report || null,
      })),
      skillGaps: skillGaps.suggestedSkills.slice(0, 30).map((item) => ({
        skill: item.label,
        priority: item.priority,
        requiredCount: item.requiredCount,
      })),
    };

    const providerInput = {
      targetRole,
      profile: contextPreview.profile,
      applications: contextPreview.applications.map(({ company, role, stage }) => ({ company, role, stage })),
      interviews: contextPreview.interviews.map(({ role, type, difficulty, state, report }) => ({
        role, type, difficulty, state,
        score: report?.overallPercent ?? null,
        strengths: report?.strengths || [],
        focusAreas: report?.focusAreas || [],
        evaluatedCount: report?.evaluatedCount || 0,
      })),
      skillGaps: contextPreview.skillGaps,
    };
    return {
      providerInput,
      contextPreview,
      context: {
        applicationsAnalyzed: applicationRows.length,
        interviewsAnalyzed: interviewRows.length,
        skillGapsIdentified: skillGaps.suggestedSkills.length,
      },
      quota: { used, limit: dailyQuota, remaining: Math.max(0, dailyQuota - used) },
    };
  }

  app.get(base, async (req, res) => {
    const targetRole = typeof req.query.targetRole === "string" ? req.query.targetRole.trim() : "";
    if (targetRole && !(targetRole in ROLE_PRESETS)) {
      return res.status(400).json({ error: "Select a supported target role preset." });
    }
    const [{ rows:items, pagination }, context] = await Promise.all([
      paginate(careerFeedback, {ownerId:req.ownerId}, req.query, {sort:{createdAt:-1},fields:["targetRole"],filterField:null,size:10}),
      buildContext(req.ownerId, req.user, targetRole),
    ]);
    res.json({
      pagination,
      items: items.map(publicFeedback),
      contextPreview: context.contextPreview,
      quota: context.quota,
      presets: Object.keys(ROLE_PRESETS),
      provider: { name: adapter.name, model: adapter.model || null, configured: Boolean(adapter.configured) },
    });
  });

  app.post(base, limit, async (req, res) => {
    const { targetRole = "", consentExternalAi = false } = req.body || {};
    if (typeof targetRole !== "string" || targetRole.trim().length > 100) {
      return res.status(400).json({ error: "Target role must be 100 characters or fewer." });
    }
    if (consentExternalAi !== true) {
      return res.status(400).json({ error: "Review the context preview and consent before sending it to the AI provider." });
    }
    if (!adapter.configured) {
      return res.status(503).json({ code: "AI_NOT_CONFIGURED", error: "AI service is not configured. Add AI_API_KEY to the server environment to generate career feedback." });
    }
    if (targetRole && !(targetRole.trim() in ROLE_PRESETS)) {
      return res.status(400).json({ error: "Select a supported target role preset or leave the target role blank." });
    }

    const context = await buildContext(req.ownerId, req.user, targetRole.trim());
    if (context.quota.remaining < 1) {
      return res.status(429).json({ error: `Daily AI feedback quota (${dailyQuota}) reached.` });
    }
    const outcome = await adapter.generateCareerFeedback(context.providerInput);
    if (!outcome.ok) {
      const status = outcome.status === "timeout" ? 504 : outcome.status === "quota" ? 429 : outcome.status === "not_configured" ? 503 : 502;
      return res.status(status).json({ code: outcome.status.toUpperCase(), error: outcome.error });
    }
    const record = {
      _id: new ObjectId(),
      ownerId: req.ownerId,
      targetRole: targetRole.trim(),
      feedback: outcome.feedback,
      context: context.context,
      createdAt: new Date(),
    };
    await careerFeedback.insertOne(record);
    res.status(201).json(publicFeedback(record));
  });

  app.delete(base + "/:feedbackId", async (req, res) => {
    if (!ObjectId.isValid(req.params.feedbackId)) {
      return res.status(400).json({ error: "Invalid career feedback ID." });
    }
    const result = await careerFeedback.deleteOne({
      _id: new ObjectId(req.params.feedbackId),
      ownerId: req.ownerId,
    });
    if (!result.deletedCount) return res.status(404).json({ error: "Career feedback not found." });
    res.sendStatus(204);
  });
}
