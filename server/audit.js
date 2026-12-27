import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";

export const AUDIT_CATEGORIES = ["auth", "role", "document", "drive", "eligibility", "export", "result", "audit"];
export const AUDIT_OUTCOMES = ["success", "denied", "error"];
export const DEFAULT_RETENTION_DAYS = 90;
export const MIN_RETENTION_DAYS = 7;
export const MAX_RETENTION_DAYS = 3650;

const REQUEST_ID_RE = /^[a-zA-Z0-9._:-]{8,64}$/;
const SENSITIVE_KEY_RE = /(password|secret|token|cookie|authorization|apikey|privatekey|mfa|otp|storagekey|content|buffer|file|resumetext|extractedtext|body|text|message|notes?|snippet|subjectpreview|html|raw|p256dh|auth|^key$|^code$)/i;

function sanitizeString(value) {
  return value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 200);
}

export function redactMetadata(input, depth = 0) {
  if (input === null || input === undefined) return input ?? null;
  if (depth > 3) return "[TRUNCATED]";
  if (typeof input === "boolean" || typeof input === "number") {
    return Number.isFinite(input) || typeof input === "boolean" ? input : null;
  }
  if (typeof input === "string") {
    return sanitizeString(input);
  }
  if (input instanceof Date) return input.toISOString();
  if (input instanceof ObjectId) return String(input);
  if (Array.isArray(input)) {
    return input.slice(0, 10).map((item) => redactMetadata(item, depth + 1));
  }
  if (typeof input === "object") {
    const out = {};
    for (const [key, value] of Object.entries(input).slice(0, 25)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = redactMetadata(value, depth + 1);
      }
    }
    return out;
  }
  return "[REDACTED]";
}

function publicAuditLog(doc) {
  return {
    id: String(doc._id),
    requestId: doc.requestId,
    actorId: doc.actorId ? String(doc.actorId) : null,
    actorEmail: doc.actorEmail || null,
    actorRole: doc.actorRole || "unknown",
    institutionId: doc.institutionId ? String(doc.institutionId) : null,
    scope: doc.scope || "platform",
    category: doc.category,
    action: doc.action,
    targetType: doc.targetType || "",
    targetId: doc.targetId || "",
    outcome: doc.outcome,
    metadata: doc.metadata || {},
    createdAt: doc.createdAt,
  };
}

export function attachRequestId(req, res, next) {
  const inbound = req.get?.("X-Request-Id");
  const requestId = typeof inbound === "string" && REQUEST_ID_RE.test(inbound) ? inbound : randomUUID();
  req.requestId = requestId;
  res.set("X-Request-Id", requestId);
  next();
}

export function createAuditService(db, { env = process.env } = {}) {
  const { auditLogs, auditSettings } = db;
  const parsedEnv = Number.parseInt(String(env.AUDIT_RETENTION_DAYS ?? ""), 10);
  const envDefault = Number.isInteger(parsedEnv) && parsedEnv >= MIN_RETENTION_DAYS && parsedEnv <= MAX_RETENTION_DAYS
    ? parsedEnv
    : DEFAULT_RETENTION_DAYS;

  let cachedDays = envDefault;
  let cachedAt = 0;

  async function getRetentionDays() {
    const now = Date.now();
    if (now - cachedAt < 30000) return cachedDays;
    try {
      const doc = await auditSettings.findOne({ _id: "retention" });
      if (doc && Number.isInteger(doc.retentionDays)) {
        cachedDays = doc.retentionDays;
      } else {
        cachedDays = envDefault;
      }
      cachedAt = now;
    } catch {
      // Fallback to cached/env value
    }
    return cachedDays;
  }

  async function setRetentionDays(days, actorId) {
    if (!Number.isInteger(days) || days < MIN_RETENTION_DAYS || days > MAX_RETENTION_DAYS) {
      return { error: `Retention must be a whole number between ${MIN_RETENTION_DAYS} and ${MAX_RETENTION_DAYS} days.` };
    }
    const now = new Date();
    await auditSettings.updateOne(
      { _id: "retention" },
      { $set: { retentionDays: days, updatedBy: actorId, updatedAt: now } },
      { upsert: true },
    );
    cachedDays = days;
    cachedAt = Date.now();
    return { retentionDays: days, updatedAt: now };
  }

  // Strictly append-only: only insertOne is exposed on auditLogs!
  async function record({
    req = null,
    requestId = null,
    actorId = null,
    actorEmail = null,
    actorRole = "system",
    institutionId = null,
    scope = null,
    category = "audit",
    action = "unknown",
    targetType = "",
    targetId = "",
    outcome = "success",
    metadata = {},
  }) {
    try {
      const retentionDays = await getRetentionDays();
      const now = new Date();
      const resolvedActorId = actorId && ObjectId.isValid(String(actorId)) ? new ObjectId(String(actorId)) : null;
      const resolvedInstId = institutionId && ObjectId.isValid(String(institutionId)) ? new ObjectId(String(institutionId)) : null;
      const resolvedScope = scope || (resolvedInstId ? "institution" : "platform");
      const doc = {
        _id: new ObjectId(),
        requestId: requestId || req?.requestId || randomUUID(),
        actorId: resolvedActorId,
        actorEmail: typeof actorEmail === "string" ? actorEmail.trim().toLowerCase().slice(0, 254) : null,
        actorRole: typeof actorRole === "string" ? sanitizeString(actorRole).slice(0, 40) : "unknown",
        institutionId: resolvedInstId,
        scope: ["platform", "institution", "personal"].includes(resolvedScope) ? resolvedScope : "platform",
        category: AUDIT_CATEGORIES.includes(category) ? category : "audit",
        action: sanitizeString(String(action || "unknown")).slice(0, 80),
        targetType: sanitizeString(String(targetType || "")).slice(0, 40),
        targetId: sanitizeString(String(targetId || "")).slice(0, 80),
        outcome: AUDIT_OUTCOMES.includes(outcome) ? outcome : "error",
        metadata: redactMetadata(metadata),
        createdAt: now,
        expiresAt: new Date(now.getTime() + retentionDays * 86400000),
      };
      await auditLogs.insertOne(doc);
      return publicAuditLog(doc);
    } catch {
      // Never break primary user flows if audit write fails unexpectedly.
      return null;
    }
  }

  return {
    record,
    getRetentionDays,
    setRetentionDays,
  };
}

export function installAuditRoutes(app, db, auditService, { authenticate }) {
  const { memberships, auditLogs } = db;

  async function requireAdmin(req, res, next) {
    if (req.user?.emailVerified !== true) {
      return res.status(403).json({ error: "Verify your email to continue." });
    }
    const adminMem = await memberships.findOne({ userId: req.ownerId, role: "admin", status: "active" });
    if (!adminMem) {
      await auditService.record({
        req,
        actorId: req.ownerId,
        actorEmail: req.user.email,
        actorRole: req.user.role || "student",
        scope: "platform",
        category: "audit",
        action: "audit.access_denied",
        targetType: "auditLogs",
        outcome: "denied",
      });
      return res.status(403).json({ error: "Admin access required." });
    }
    next();
  }

  app.use("/api/admin/audit-logs", authenticate, requireAdmin);

  // Retention settings
  app.get("/api/admin/audit-logs/retention", async (req, res) => {
    const retentionDays = await auditService.getRetentionDays();
    res.json({
      retentionDays,
      minDays: MIN_RETENTION_DAYS,
      maxDays: MAX_RETENTION_DAYS,
    });
  });

  app.put("/api/admin/audit-logs/retention", async (req, res) => {
    const raw = Number(req.body?.retentionDays);
    const result = await auditService.setRetentionDays(raw, req.ownerId);
    if (result.error) return res.status(400).json({ error: result.error });
    await auditService.record({
      req,
      actorId: req.ownerId,
      actorEmail: req.user.email,
      actorRole: "admin",
      scope: "platform",
      category: "audit",
      action: "audit.retention_updated",
      targetType: "auditSettings",
      targetId: "retention",
      outcome: "success",
      metadata: { retentionDays: result.retentionDays },
    });
    res.json(result);
  });

  // Scoped admin viewer with filters & pagination
  app.get("/api/admin/audit-logs", async (req, res) => {
    const filter = {};
    if (typeof req.query.category === "string" && AUDIT_CATEGORIES.includes(req.query.category)) {
      filter.category = req.query.category;
    }
    if (typeof req.query.outcome === "string" && AUDIT_OUTCOMES.includes(req.query.outcome)) {
      filter.outcome = req.query.outcome;
    }
    if (typeof req.query.action === "string" && req.query.action.trim()) {
      const escaped = req.query.action.trim().slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.action = new RegExp(escaped, "i");
    }
    if (typeof req.query.actorEmail === "string" && req.query.actorEmail.trim()) {
      filter.actorEmail = req.query.actorEmail.trim().toLowerCase().slice(0, 254);
    }
    if (typeof req.query.requestId === "string" && req.query.requestId.trim()) {
      filter.requestId = req.query.requestId.trim().slice(0, 64);
    }
    if (typeof req.query.institutionId === "string" && ObjectId.isValid(req.query.institutionId)) {
      filter.institutionId = new ObjectId(req.query.institutionId);
    }
    if (req.query.from || req.query.to) {
      filter.createdAt = {};
      if (typeof req.query.from === "string" && req.query.from) {
        const d = new Date(req.query.from);
        if (!Number.isNaN(d.getTime())) filter.createdAt.$gte = d;
      }
      if (typeof req.query.to === "string" && req.query.to) {
        const d = new Date(req.query.to);
        if (!Number.isNaN(d.getTime())) filter.createdAt.$lte = d;
      }
      if (!Object.keys(filter.createdAt).length) delete filter.createdAt;
    }

    const page = Math.max(Number.parseInt(String(req.query.page ?? "1"), 10) || 1, 1);
    const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit ?? "25"), 10) || 25, 1), 100);
    const skip = (page - 1) * limit;

    const [total, docs] = await Promise.all([
      auditLogs.countDocuments(filter),
      auditLogs.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    ]);

    res.json({
      items: docs.map(publicAuditLog),
      total,
      page,
      limit,
      hasMore: skip + limit < total,
    });
  });

  // Explicitly forbid ordinary update or delete operations on append-only audit logs!
  const immutable = (req, res) =>
    res.status(405).json({ error: "Audit logs are append-only and cannot be modified or deleted." });
  app.put("/api/admin/audit-logs", immutable);
  app.patch("/api/admin/audit-logs", immutable);
  app.delete("/api/admin/audit-logs", immutable);
  app.put("/api/admin/audit-logs/:id", immutable);
  app.patch("/api/admin/audit-logs/:id", immutable);
  app.delete("/api/admin/audit-logs/:id", immutable);
}
