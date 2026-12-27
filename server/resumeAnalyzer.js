import { paginate } from "./pagination.js";
import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { rateLimit } from "express-rate-limit";
import { extractResumeText, redactResumeText } from "./resumeText.js";
import { scoreResume } from "./resumeScorer.js";
import { createAiAdapter } from "./aiAdapter.js";

function startOfUtcDay(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function publicAnalysis(doc) {
  return {
    id: String(doc._id),
    documentId: String(doc.documentId),
    documentLabel: doc.documentLabel,
    documentVersion: doc.documentVersion,
    targetRole: doc.targetRole || "",
    redactionCounts: doc.redactionCounts,
    score: doc.score,
    scoreLabel: doc.scoreLabel || "Hirevia AI estimate",
    breakdown: doc.breakdown,
    suspiciousInstructions: Boolean(doc.suspiciousInstructions),
    aiStatus: doc.aiStatus,
    aiError: doc.aiError || null,
    aiFeedback: doc.aiFeedback || null,
    createdAt: doc.createdAt,
  };
}

export function installResumeAnalyzer(app, db, { storage, aiAdapter, env = process.env } = {}) {
  const { documents, resumeAnalyses } = db;
  const adapter = aiAdapter || createAiAdapter(env);
  const dailyQuota = Math.min(Math.max(1, Number(env.AI_DAILY_QUOTA) || 10), 200);
  const base = "/api/resume-analyzer";

  const limit = rateLimit({
    windowMs: 60000,
    limit: 15,
    message: { error: "Too many analysis requests. Wait a minute and try again." },
  });

  async function quotaUsed(ownerId) {
    return resumeAnalyses.countDocuments({
      ownerId,
      createdAt: { $gte: startOfUtcDay() },
      aiStatus: { $in: ["completed", "failed", "malformed"] },
    });
  }

  async function loadOwnedPdf(ownerId, docId) {
    if (typeof docId !== "string" || !ObjectId.isValid(docId)) {
      return { status: 400, error: "Select a valid resume document." };
    }
    const doc = await documents.findOne({ _id: new ObjectId(docId), ownerId, type: "resume" });
    if (!doc) return { status: 404, error: "Resume document not found." };
    if (!["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(doc.mimeType)) {
      return { status: 400, error: "Resume analyzer supports PDF and DOCX resumes only." };
    }
    const activeStorage = storage || app.locals.documentStorage;
    if (!activeStorage) return { status: 503, error: "Document storage is unavailable." };
    let buffer;
    try {
      buffer = await activeStorage.get(doc.storageKey);
    } catch {
      return { status: 404, error: "Stored resume file is unavailable." };
    }
    return { doc, buffer };
  }

  app.get(base, async (req, res) => {
    const [resumes, { rows:analyses, pagination }, used] = await Promise.all([
      documents.find(
        { ownerId: req.ownerId, type: "resume", mimeType: { $in: [
          "application/pdf",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ] } },
        { projection: { label: 1, version: 1, originalName: 1, createdAt: 1 } },
      ).sort({ createdAt: -1, version: -1 }).toArray(),
      paginate(resumeAnalyses, {ownerId:req.ownerId}, req.query, {sort:{createdAt:-1},fields:["jobDescription","resumeLabel"],filterField:null,size:30}),
      quotaUsed(req.ownerId),
    ]);
    res.json({
      resumes: resumes.map((r) => ({
        id: String(r._id),
        label: r.label,
        version: r.version,
        originalName: r.originalName,
        mimeType: r.mimeType,
        createdAt: r.createdAt,
      })),
      pagination,
      analyses: analyses.map(publicAnalysis),
      quota: { used, limit: dailyQuota, remaining: Math.max(0, dailyQuota - used) },
      provider: { name: adapter.name, model: adapter.model || null, configured: Boolean(adapter.configured) },
    });
  });

  app.post(base + "/preview", limit, async (req, res) => {
    const loaded = await loadOwnedPdf(req.ownerId, req.body?.documentId);
    if (loaded.error) return res.status(loaded.status).json({ error: loaded.error });
    const extracted = await extractResumeText(loaded.buffer, loaded.doc.mimeType);
    if (extracted.scanned) {
      return res.json({
        documentId: String(loaded.doc._id),
        label: loaded.doc.label,
        version: loaded.doc.version,
        scanned: true,
        warning: extracted.warning,
        suspiciousInstructions: false,
        redactionCounts: { emails: 0, phones: 0, urls: 0, postal: 0 },
        redactedPreview: "",
      });
    }
    const redacted = redactResumeText(extracted.text);
    res.json({
      documentId: String(loaded.doc._id),
      label: loaded.doc.label,
      version: loaded.doc.version,
      scanned: false,
      warning: null,
      suspiciousInstructions: redacted.suspiciousInstructions,
      redactionCounts: redacted.counts,
      redactedPreview: redacted.redactedText.slice(0, 6000),
    });
  });

  app.post(base + "/analyze", limit, async (req, res) => {
    const { documentId, targetRole = "", jobDescription, useAi = false, consentExternalAi = false } = req.body || {};
    if (typeof targetRole !== "string" || targetRole.trim().length > 100) {
      return res.status(400).json({ error: "Target job role must be 100 characters or fewer." });
    }
    if (typeof jobDescription !== "string" || jobDescription.length > 10000) {
      return res.status(400).json({ error: "Enter a job description of up to 10,000 characters." });
    }
    if (typeof useAi !== "boolean" || typeof consentExternalAi !== "boolean") {
      return res.status(400).json({ error: "Invalid consent option." });
    }
    if (useAi && !consentExternalAi) {
      return res.status(400).json({ error: "Confirm consent to send redacted resume text to the AI provider." });
    }
    if (useAi && !adapter.configured) {
      return res.status(503).json({ code: "AI_NOT_CONFIGURED", error: "AI service is not configured. Add AI_API_KEY to the server environment to enable AI feedback." });
    }

    const loaded = await loadOwnedPdf(req.ownerId, documentId);
    if (loaded.error) return res.status(loaded.status).json({ error: loaded.error });

    const extracted = await extractResumeText(loaded.buffer, loaded.doc.mimeType);
    if (extracted.scanned) {
      return res.status(422).json({ code: "SCANNED_PDF", error: extracted.warning });
    }

    const redacted = redactResumeText(extracted.text);
    const scored = scoreResume(redacted.redactedText, jobDescription);
    if (scored.emptyRequirements) {
      return res.status(400).json({
        code: "EMPTY_REQUIREMENTS",
        error: "No recognizable skills or requirements were found in the job description.",
      });
    }

    let aiStatus = "skipped";
    let aiFeedback = null;
    let aiError = null;
    if (useAi && consentExternalAi) {
      const used = await quotaUsed(req.ownerId);
      if (used >= dailyQuota) {
        return res.status(429).json({
          code: "QUOTA_EXCEEDED",
          error: `Daily AI analysis quota (${dailyQuota}) reached. Uncheck AI feedback to run the deterministic Hirevia AI estimate.`,
        });
      }
      const outcome = await adapter.analyze({
        redactedResume: redacted.redactedText,
        targetRole: targetRole.trim(),
        jobDescription: jobDescription.trim(),
        missingSkills: scored.breakdown.missingSkills,
        missingKeywords: scored.breakdown.missingKeywords,
      });
      aiStatus = outcome.status;
      if (outcome.ok) aiFeedback = outcome.feedback;
      else aiError = outcome.error;
    }

    const record = {
      _id: new ObjectId(),
      ownerId: req.ownerId,
      documentId: loaded.doc._id,
      targetRole: targetRole.trim(),
      documentLabel: loaded.doc.label,
      documentVersion: loaded.doc.version,
      jobDescriptionHash: createHash("sha256").update(jobDescription.trim().toLowerCase()).digest("hex"),
      redactionCounts: redacted.counts,
      score: scored.score,
      scoreLabel: scored.scoreLabel,
      breakdown: scored.breakdown,
      suspiciousInstructions: redacted.suspiciousInstructions,
      aiStatus,
      aiError,
      aiFeedback,
      createdAt: new Date(),
    };
    await resumeAnalyses.insertOne(record);
    res.status(201).json(publicAnalysis(record));
  });

  app.delete(base + "/:analysisId", async (req, res) => {
    const id = req.params.analysisId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid analysis ID." });
    const result = await resumeAnalyses.deleteOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!result.deletedCount) return res.status(404).json({ error: "Analysis not found." });
    res.sendStatus(204);
  });
}
