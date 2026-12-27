import { paginate } from "./pagination.js";
import { createRequire } from "node:module";
import { ObjectId } from "mongodb";
import PDFDocument from "pdfkit";
import { rateLimit } from "express-rate-limit";
import { createAiAdapter, detectInventedMetrics } from "./aiAdapter.js";
import { extractResumeText, redactResumeText } from "./resumeText.js";

const font = createRequire(import.meta.url).resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf");
const VALID_TONES = ["professional", "concise", "enthusiastic"];

function startOfUtcDay(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function safeFilename(value) {
  return String(value || "cover-letter")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "cover-letter";
}

function computeMissingDetails({ recruiterName, applicantName, hasExperience, jobDescription, hasResume }) {
  const missing = [];
  if (!recruiterName) missing.push("Recruiter name not provided — letter will address Hiring Team.");
  if (!applicantName) missing.push("Applicant name not set in Profile settings.");
  if (!hasExperience) missing.push("No work experience provided — draft will highlight projects and coursework without fabricating employment.");
  if (!jobDescription?.trim()) missing.push("Job description not provided — draft uses role title and supplied profile facts only.");
  if (!hasResume) missing.push("No PDF resume selected — draft uses profile facts only.");
  return missing;
}

function validateLetterInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Provide cover letter details." };
  }
  const company = typeof body.company === "string" ? body.company.trim() : "";
  const role = typeof body.role === "string" ? body.role.trim() : "";
  const recruiterName = typeof body.recruiterName === "string" ? body.recruiterName.trim() : "";
  const jobDescription = typeof body.jobDescription === "string" ? body.jobDescription.trim() : "";
  const tone = body.tone || "professional";
  const documentId = body.documentId || "";

  if (!company || company.length > 80) return { error: "Enter a company name (1–80 characters)." };
  if (!role || role.length > 100) return { error: "Enter a role title (1–100 characters)." };
  if (recruiterName.length > 100) return { error: "Recruiter name must be 100 characters or fewer." };
  if (jobDescription.length > 10000) return { error: "Job description must be 10,000 characters or fewer." };
  if (!VALID_TONES.includes(tone)) return { error: "Choose professional, concise, or enthusiastic tone." };
  if (documentId && (typeof documentId !== "string" || !ObjectId.isValid(documentId))) {
    return { error: "Invalid resume document ID." };
  }
  return { value: { company, role, recruiterName, jobDescription, tone, documentId } };
}

function publicLetter(doc) {
  const versions = Array.isArray(doc.versions) ? doc.versions : [];
  const current = versions.find((v) => v.version === doc.currentVersion) || versions.at(-1) || null;
  return {
    id: String(doc._id),
    company: doc.company,
    role: doc.role,
    recruiterName: doc.recruiterName || "",
    tone: doc.tone,
    jobDescription: doc.jobDescription || "",
    documentId: doc.documentId ? String(doc.documentId) : null,
    documentLabel: doc.documentLabel || null,
    documentVersion: doc.documentVersion ?? null,
    currentVersion: doc.currentVersion,
    currentDraft: current?.content || "",
    missingDetails: current?.missingDetails || doc.missingDetails || [],
    warnings: current?.warnings || [],
    inventedMetrics: current?.inventedMetrics || [],
    versions: versions.map((v) => ({
      version: v.version,
      content: v.content,
      source: v.source,
      tone: v.tone,
      missingDetails: v.missingDetails || [],
      warnings: v.warnings || [],
      inventedMetrics: v.inventedMetrics || [],
      createdAt: v.createdAt,
    })),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function installCoverLetters(app, db, { storage, aiAdapter, env = process.env } = {}) {
  const { documents, coverLetters } = db;
  const adapter = aiAdapter || createAiAdapter(env);
  const dailyQuota = Math.min(Math.max(1, Number(env.AI_DAILY_QUOTA) || 10), 200);
  const base = "/api/cover-letters";
  const limit = rateLimit({
    windowMs: 60000,
    limit: 15,
    message: { error: "Too many cover letter requests. Wait a minute and try again." },
  });

  async function buildSuppliedContext(user, input) {
    const profile = user.profile || {};
    const applicantName = typeof profile.name === "string" ? profile.name.trim() : "";
    const rawExperience = typeof profile.experience === "string" ? profile.experience.trim() : "";
    const experience = redactResumeText(rawExperience).redactedText;
    const skills = Array.isArray(profile.skills) ? profile.skills : [];
    let redactedResume = "";
    let documentDoc = null;
    let redactionCounts = { emails: 0, phones: 0, urls: 0, postal: 0 };

    if (input.documentId) {
      documentDoc = await documents.findOne({
        _id: new ObjectId(input.documentId),
        ownerId: user._id,
        type: "resume",
      });
      if (!documentDoc) return { status: 404, error: "Selected resume version not found." };
      const activeStorage = storage || app.locals.documentStorage;
      if (!activeStorage) return { status: 503, error: "Document storage is unavailable." };
      if (["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(documentDoc.mimeType)) {
        let buf;
        try {
          buf = await activeStorage.get(documentDoc.storageKey);
        } catch {
          return { status: 404, error: "Stored resume file is unavailable." };
        }
        const extracted = await extractResumeText(buf, documentDoc.mimeType);
        if (extracted.scanned) return { status: 422, error: extracted.warning };
        const redacted = redactResumeText(extracted.text);
        redactedResume = redacted.redactedText.slice(0, 8000);
        redactionCounts = redacted.counts;
      }
    }

    const hasExperience = Boolean(
      rawExperience ||
      /\b(?:intern|internship|engineer|developer|worked at|employment|experience)\b/i.test(redactedResume),
    );
    const missingDetails = computeMissingDetails({
      recruiterName: input.recruiterName,
      applicantName,
      hasExperience,
      jobDescription: input.jobDescription,
      hasResume: Boolean(documentDoc),
    });

    const suppliedSourceText = [
      applicantName,
      experience,
      skills.join(" "),
      redactedResume,
      input.jobDescription,
      input.company,
      input.role,
    ].join("\n");

    return {
      applicantName,
      experience,
      skills,
      hasExperience,
      redactedResume,
      redactionCounts,
      documentDoc,
      missingDetails,
      suppliedSourceText,
    };
  }

  async function quotaUsed(ownerId) {
    const docs = await coverLetters.find(
      { ownerId, updatedAt: { $gte: startOfUtcDay() } },
      { projection: { versions: 1 } },
    ).toArray();
    const start = startOfUtcDay();
    let count = 0;
    for (const d of docs) {
      for (const v of d.versions || []) {
        if (v.source === "ai" && v.createdAt && new Date(v.createdAt) >= start) count++;
      }
    }
    return count;
  }

  app.get(base, async (req, res) => {
    const [{ rows:letters, pagination }, resumes, used] = await Promise.all([
      paginate(coverLetters, {ownerId:req.ownerId}, req.query, {sort:{updatedAt:-1},fields:["company","role"],filterField:null,size:50}),
      documents.find(
        { ownerId: req.ownerId, type: "resume" },
        { projection: { label: 1, version: 1, originalName: 1, mimeType: 1 } },
      ).sort({ createdAt: -1, version: -1 }).toArray(),
      quotaUsed(req.ownerId),
    ]);
    res.json({
      pagination,
      items: letters.map(publicLetter),
      resumes: resumes.map((r) => ({
        id: String(r._id),
        label: r.label,
        version: r.version,
        originalName: r.originalName,
        isExtractable: ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(r.mimeType),
      })),
      tones: VALID_TONES,
      quota: { used, limit: dailyQuota, remaining: Math.max(0, dailyQuota - used) },
      provider: { name: adapter.name, model: adapter.model || null, configured: Boolean(adapter.configured) },
    });
  });

  app.post(base + "/preview", limit, async (req, res) => {
    const { value, error } = validateLetterInput(req.body);
    if (error) return res.status(400).json({ error });
    const ctx = await buildSuppliedContext(req.user, value);
    if (ctx.error) return res.status(ctx.status || 400).json({ error: ctx.error });
    res.json({
      willSend: {
        company: value.company,
        role: value.role,
        recruiterName: value.recruiterName || null,
        tone: value.tone,
        applicantName: ctx.applicantName || null,
        skills: ctx.skills,
        experience: ctx.experience,
        jobDescription: value.jobDescription,
        redactedResumePreview: ctx.redactedResume.slice(0, 3000),
      },
      redactionCounts: ctx.redactionCounts,
      missingDetails: ctx.missingDetails,
    });
  });

  app.post(base + "/generate", limit, async (req, res) => {
    if (req.body?.consentExternalAi !== true) {
      return res.status(400).json({ error: "Confirm consent before sending supplied details to the AI adapter." });
    }
    if (!adapter.configured) {
      return res.status(503).json({ code: "AI_NOT_CONFIGURED", error: "AI service is not configured. Add AI_API_KEY to the server environment to generate cover letters." });
    }
    const { value, error } = validateLetterInput(req.body);
    if (error) return res.status(400).json({ error });
    const used = await quotaUsed(req.ownerId);
    if (used >= dailyQuota) {
      return res.status(429).json({ error: `Daily AI generation quota (${dailyQuota}) reached.` });
    }
    const ctx = await buildSuppliedContext(req.user, value);
    if (ctx.error) return res.status(ctx.status || 400).json({ error: ctx.error });

    const outcome = await adapter.generateCoverLetter({
      company: value.company,
      role: value.role,
      recruiterName: value.recruiterName,
      tone: value.tone,
      applicantName: ctx.applicantName,
      hasExperience: ctx.hasExperience,
      skills: ctx.skills,
      experience: ctx.experience,
      jobDescription: value.jobDescription,
      redactedResume: ctx.redactedResume,
    });

    if (!outcome.ok) {
      const code = outcome.status === "timeout" ? 504 : outcome.status === "quota" ? 429 : outcome.status === "not_configured" ? 503 : 502;
      return res.status(code).json({ code: outcome.status.toUpperCase(), error: outcome.error });
    }

    const inventedMetrics = detectInventedMetrics(outcome.draft, ctx.suppliedSourceText);
    const warnings = inventedMetrics.length
      ? [`Draft contains numbers/metrics not found in your supplied facts (${inventedMetrics.join(", ")}). Verify or remove them before using.`]
      : [];

    const now = new Date();
    const record = {
      _id: new ObjectId(),
      ownerId: req.ownerId,
      company: value.company,
      role: value.role,
      recruiterName: value.recruiterName,
      tone: value.tone,
      jobDescription: value.jobDescription,
      documentId: ctx.documentDoc?._id || null,
      documentLabel: ctx.documentDoc?.label || null,
      documentVersion: ctx.documentDoc?.version ?? null,
      currentVersion: 1,
      missingDetails: ctx.missingDetails,
      versions: [{
        version: 1,
        content: outcome.draft,
        source: adapter.name === "Demo mode (simulated)" ? "demo" : "ai",
        tone: value.tone,
        missingDetails: ctx.missingDetails,
        warnings,
        inventedMetrics,
        createdAt: now,
      }],
      createdAt: now,
      updatedAt: now,
    };
    await coverLetters.insertOne(record);
    res.status(201).json(publicLetter(record));
  });

  app.put(base + "/:letterId", async (req, res) => {
    const id = req.params.letterId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid cover letter ID." });
    const content = req.body?.content;
    if (typeof content !== "string" || !content.trim() || content.length > 8000) {
      return res.status(400).json({ error: "Draft content must be 1 to 8,000 characters." });
    }
    const existing = await coverLetters.findOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!existing) return res.status(404).json({ error: "Cover letter not found." });

    const nextVersion = (existing.currentVersion || 0) + 1;
    const now = new Date();
    const updated = await coverLetters.findOneAndUpdate(
      { _id: existing._id, ownerId: req.ownerId },
      {
        $set: { currentVersion: nextVersion, updatedAt: now },
        $push: {
          versions: {
            version: nextVersion,
            content: content.trim(),
            source: "manual",
            tone: existing.tone,
            missingDetails: existing.missingDetails || [],
            warnings: [],
            inventedMetrics: [],
            createdAt: now,
          },
        },
      },
      { returnDocument: "after" },
    );
    res.json(publicLetter(updated));
  });

  app.post(base + "/:letterId/regenerate", limit, async (req, res) => {
    const id = req.params.letterId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid cover letter ID." });
    if (req.body?.consentExternalAi !== true) {
      return res.status(400).json({ error: "Confirm consent before regenerating via the AI adapter." });
    }
    if (!adapter.configured) {
      return res.status(503).json({ code: "AI_NOT_CONFIGURED", error: "AI service is not configured. Add AI_API_KEY to the server environment to regenerate cover letters." });
    }
    const existing = await coverLetters.findOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!existing) return res.status(404).json({ error: "Cover letter not found." });
    const used = await quotaUsed(req.ownerId);
    if (used >= dailyQuota) {
      return res.status(429).json({ error: `Daily AI generation quota (${dailyQuota}) reached.` });
    }

    const tone = req.body?.tone && VALID_TONES.includes(req.body.tone) ? req.body.tone : existing.tone;
    const ctx = await buildSuppliedContext(req.user, {
      company: existing.company,
      role: existing.role,
      recruiterName: existing.recruiterName || "",
      jobDescription: existing.jobDescription || "",
      tone,
      documentId: existing.documentId ? String(existing.documentId) : "",
    });
    if (ctx.error) return res.status(ctx.status || 400).json({ error: ctx.error });

    const outcome = await adapter.generateCoverLetter({
      company: existing.company,
      role: existing.role,
      recruiterName: existing.recruiterName || "",
      tone,
      applicantName: ctx.applicantName,
      hasExperience: ctx.hasExperience,
      skills: ctx.skills,
      experience: ctx.experience,
      jobDescription: existing.jobDescription || "",
      redactedResume: ctx.redactedResume,
    });
    if (!outcome.ok) {
      const code = outcome.status === "timeout" ? 504 : outcome.status === "quota" ? 429 : outcome.status === "not_configured" ? 503 : 502;
      // Preserve existing manual and AI versions untouched on provider failure/timeout.
      return res.status(code).json({ code: outcome.status.toUpperCase(), error: outcome.error });
    }

    const inventedMetrics = detectInventedMetrics(outcome.draft, ctx.suppliedSourceText);
    const warnings = inventedMetrics.length
      ? [`Regenerated draft contains numbers/metrics not found in your supplied facts (${inventedMetrics.join(", ")}). Verify or remove them before using.`]
      : [];
    const nextVersion = (existing.versions?.reduce((m, v) => Math.max(m, v.version || 0), 0) || existing.currentVersion || 0) + 1;
    const now = new Date();
    const updated = await coverLetters.findOneAndUpdate(
      { _id: existing._id, ownerId: req.ownerId },
      {
        $set: { currentVersion: nextVersion, tone, updatedAt: now },
        $push: {
          versions: {
            version: nextVersion,
            content: outcome.draft,
            source: adapter.name === "Demo mode (simulated)" ? "demo" : "ai",
            tone,
            missingDetails: ctx.missingDetails,
            warnings,
            inventedMetrics,
            createdAt: now,
          },
        },
      },
      { returnDocument: "after" },
    );
    res.json(publicLetter(updated));
  });

  app.get(base + "/:letterId/pdf", async (req, res) => {
    const id = req.params.letterId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid cover letter ID." });
    const doc = await coverLetters.findOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!doc) return res.status(404).json({ error: "Cover letter not found." });

    const requestedVersion = req.query.version ? Number(req.query.version) : doc.currentVersion;
    const versionEntry = (doc.versions || []).find((v) => v.version === requestedVersion) || doc.versions?.at(-1);
    if (!versionEntry) return res.status(404).json({ error: "Cover letter version not found." });

    const filename = safeFilename(`${doc.company}-${doc.role}-v${versionEntry.version}`) + ".pdf";
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    });

    const pdf = new PDFDocument({ margin: 56, size: "A4" });
    pdf.font(font);
    pdf.pipe(res);
    pdf.fontSize(15).fillColor("#152445").text(`${doc.company} — ${doc.role}`);
    pdf.fontSize(10).fillColor("#505f79").text(`Version ${versionEntry.version} · ${new Date(versionEntry.createdAt).toLocaleDateString()}`);
    pdf.moveDown(1.2);
    pdf.fontSize(11).fillColor("#172443").text(versionEntry.content, { lineGap: 4 });
    pdf.end();
  });

  app.delete(base + "/:letterId", async (req, res) => {
    const id = req.params.letterId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid cover letter ID." });
    const result = await coverLetters.deleteOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!result.deletedCount) return res.status(404).json({ error: "Cover letter not found." });
    res.sendStatus(204);
  });
}
