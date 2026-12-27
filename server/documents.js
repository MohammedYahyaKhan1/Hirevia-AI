import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import multer from "multer";
import { ObjectId } from "mongodb";
import { localPrivateStorage } from "./storage.js";

export const DOCUMENT_TYPES = ["resume", "cover_letter", "offer", "certificate"];

export const TYPE_LIMITS = {
  resume: 5 * 1024 * 1024,
  cover_letter: 5 * 1024 * 1024,
  offer: 10 * 1024 * 1024,
  certificate: 10 * 1024 * 1024,
};

const MAX_UPLOAD_BYTES = Math.max(...Object.values(TYPE_LIMITS));

const ALLOWED_EXTENSIONS = {
  resume: new Set([".pdf", ".docx"]),
  cover_letter: new Set([".pdf", ".docx"]),
  offer: new Set([".pdf", ".docx", ".png", ".jpg", ".jpeg"]),
  certificate: new Set([".pdf", ".docx", ".png", ".jpg", ".jpeg"]),
};

const MIME_BY_EXT = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

export function sanitizeFilename(raw) {
  const base = path.basename(String(raw || "document"));
  const cleaned = base
    .replace(/[\x00-\x1F\x7F\u200B-\u200F\u202A-\u202E\u2066-\u2069"\\/:*?<>|]/g, "_")
    .trim();
  return (cleaned || "document").slice(0, 120);
}

export function detectFileType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return null;
  // PDF: %PDF-
  if (buffer.subarray(0, 5).toString("ascii") === "%PDF-") {
    return "application/pdf";
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return "image/png";
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  // DOCX (ZIP with [Content_Types].xml marker)
  if (buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
    const sample = buffer.subarray(0, Math.min(buffer.length, 65536)).toString("latin1");
    if (sample.includes("[Content_Types].xml")) {
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    }
  }
  return null;
}

function publicDocument(doc, linkedCount = 0) {
  return {
    id: String(doc._id),
    type: doc.type,
    familyId: String(doc.familyId),
    label: doc.label,
    version: doc.version,
    immutable: Boolean(doc.immutable),
    originalName: doc.originalName,
    mimeType: doc.mimeType,
    size: doc.size,
    sha256: doc.sha256,
    linkedCount,
    createdAt: doc.createdAt,
  };
}

function reachedInterview(app) {
  if (["Interview", "Offer"].includes(app.stage)) return true;
  if (["Scheduled", "Attended"].includes(app.interviewStatus)) return true;
  if (Array.isArray(app.history)) {
    return app.history.some((ev) => ev?.to === "Interview" || ev?.from === "Interview");
  }
  return false;
}

function reachedOffer(app) {
  if (app.stage === "Offer") return true;
  if (Array.isArray(app.history)) {
    return app.history.some((ev) => ev?.to === "Offer" || ev?.from === "Offer");
  }
  return false;
}

export async function computeResumeStats(db, ownerId) {
  const [resumes, linkedApps] = await Promise.all([
    db.documents.find({ ownerId, type: "resume" }).sort({ createdAt: -1, version: -1 }).toArray(),
    db.applications.find(
      { ownerId, resumeDocumentId: { $type: "objectId" } },
      { projection: { resumeDocumentId: 1, stage: 1, interviewStatus: 1, history: 1 } },
    ).toArray(),
  ]);

  const byDoc = new Map();
  for (const app of linkedApps) {
    const key = String(app.resumeDocumentId);
    if (!byDoc.has(key)) byDoc.set(key, []);
    byDoc.get(key).push(app);
  }

  return resumes.map((doc) => {
    const apps = byDoc.get(String(doc._id)) || [];
    const n = apps.length;
    const interviewsReached = apps.filter(reachedInterview).length;
    const offersCount = apps.filter(reachedOffer).length;
    return {
      documentId: String(doc._id),
      familyId: String(doc.familyId),
      label: doc.label,
      version: doc.version,
      originalName: doc.originalName,
      createdAt: doc.createdAt,
      applicationsCount: n,
      interviewsReached,
      offersCount,
      interviewConversionRate: n > 0 ? Math.round((interviewsReached / n) * 1000) / 10 : null,
      offerConversionRate: n > 0 ? Math.round((offersCount / n) * 1000) / 10 : null,
    };
  });
}

export async function cleanupOrphanDocuments(db, storage) {
  const keys = await storage.listKeys();
  if (!keys.length) return { checked: 0, removed: 0 };
  const active = new Set(
    (await db.documents.find({ storageKey: { $in: keys } }, { projection: { storageKey: 1 } }).toArray())
      .map((d) => d.storageKey),
  );
  let removed = 0;
  for (const key of keys) {
    if (!active.has(key)) {
      await storage.remove(key);
      removed++;
    }
  }
  return { checked: keys.length, removed };
}

export function installDocuments(app, db, storage = localPrivateStorage()) {
  const { documents, applications } = db;
  const base = "/api/documents";

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5, fieldSize: 2048 },
  });

  app.get(base + "/stats", async (req, res) => {
    res.json({ resumeStats: await computeResumeStats(db, req.ownerId) });
  });

  app.get(base, async (req, res) => {
    const type = req.query.type;
    if (type !== undefined && type !== "" && !DOCUMENT_TYPES.includes(type)) {
      return res.status(400).json({ error: "Invalid document type." });
    }
    const filter = { ownerId: req.ownerId, ...(type ? { type } : {}) };
    const [docs, linkedRows, resumeStats] = await Promise.all([
      documents.find(filter).sort({ createdAt: -1, version: -1 }).toArray(),
      applications.aggregate([
        { $match: { ownerId: req.ownerId, resumeDocumentId: { $type: "objectId" } } },
        { $group: { _id: "$resumeDocumentId", count: { $sum: 1 } } },
      ]).toArray(),
      computeResumeStats(db, req.ownerId),
    ]);
    const counts = new Map(linkedRows.map((r) => [String(r._id), r.count]));
    res.json({
      items: docs.map((d) => publicDocument(d, counts.get(String(d._id)) || 0)),
      resumeStats,
      limits: TYPE_LIMITS,
    });
  });

  app.post(base, (req, res, next) => {
    upload.single("file")(req, res, (err) => {
      if (err) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return res.status(413).json({ error: "File exceeds maximum allowed upload size." });
        }
        return res.status(400).json({ error: "Invalid file upload." });
      }
      next();
    });
  }, async (req, res) => {
    const type = req.body?.type;
    if (!DOCUMENT_TYPES.includes(type)) {
      return res.status(400).json({ error: "Select a valid document type." });
    }
    const file = req.file;
    if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
      return res.status(400).json({ error: "Select a non-empty file to upload." });
    }
    const maxSize = TYPE_LIMITS[type];
    if (file.buffer.length > maxSize) {
      return res.status(413).json({ error: `File exceeds the ${Math.round(maxSize / (1024 * 1024))} MB limit for ${type}.` });
    }

    const originalName = sanitizeFilename(file.originalname);
    const ext = path.extname(originalName).toLowerCase();
    if (!ALLOWED_EXTENSIONS[type].has(ext)) {
      return res.status(400).json({ error: `Unsupported file extension for ${type}.` });
    }

    const detectedMime = detectFileType(file.buffer);
    const expectedMime = MIME_BY_EXT[ext];
    if (!detectedMime || detectedMime !== expectedMime) {
      return res.status(400).json({ error: "File content does not match its declared type or is disallowed." });
    }

    let familyId = new ObjectId();
    let version = 1;
    let label = typeof req.body?.label === "string" ? req.body.label.trim().slice(0, 100) : "";
    const baseDocumentId = req.body?.baseDocumentId;
    if (baseDocumentId) {
      if (typeof baseDocumentId !== "string" || !ObjectId.isValid(baseDocumentId)) {
        return res.status(400).json({ error: "Invalid base document ID." });
      }
      const existing = await documents.findOne({ _id: new ObjectId(baseDocumentId), ownerId: req.ownerId });
      if (!existing) return res.status(404).json({ error: "Base document not found." });
      if (existing.type !== type) {
        return res.status(400).json({ error: "New version must have the same document type." });
      }
      familyId = existing.familyId;
      const latest = await documents.findOne(
        { ownerId: req.ownerId, familyId },
        { sort: { version: -1 }, projection: { version: 1, label: 1 } },
      );
      version = (latest?.version ?? 0) + 1;
      if (!label) label = existing.label;
    }
    if (!label) label = originalName.replace(/\.[^.]+$/, "").slice(0, 100) || "Untitled document";

    const docId = new ObjectId();
    const storageKey = randomUUID().toLowerCase();
    const sha256 = createHash("sha256").update(file.buffer).digest("hex");
    const record = {
      _id: docId,
      ownerId: req.ownerId,
      type,
      familyId: baseDocumentId ? familyId : docId,
      label,
      version,
      immutable: type === "resume",
      originalName,
      mimeType: detectedMime,
      size: file.buffer.length,
      sha256,
      storageKey,
      createdAt: new Date(),
    };

    await storage.put(storageKey, file.buffer);
    try {
      await documents.insertOne(record);
    } catch (err) {
      // Orphan cleanup: remove stored bytes immediately if DB write fails.
      await storage.remove(storageKey).catch(() => {});
      throw err;
    }

    await app.locals.audit?.record({
      req, actorId: req.ownerId, actorEmail: req.user?.email, actorRole: req.user?.role || "student",
      scope: "personal", category: "document", action: "document.uploaded",
      targetType: "document", targetId: docId, outcome: "success",
      metadata: { type, version, size: record.size, mimeType: record.mimeType },
    });
    res.status(201).json(publicDocument(record, 0));
  });

  app.get(base + "/:docId/download", async (req, res) => {
    const id = req.params.docId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid document ID." });
    const doc = await documents.findOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!doc) {
      await app.locals.audit?.record({
        req, actorId: req.ownerId, actorEmail: req.user?.email, actorRole: req.user?.role || "student",
        scope: "personal", category: "document", action: "document.downloaded",
        targetType: "document", targetId: id, outcome: "denied",
      });
      return res.status(404).json({ error: "Document not found." });
    }
    let content;
    try {
      content = await storage.get(doc.storageKey);
    } catch (err) {
      if (err.code === "ENOENT") return res.status(404).json({ error: "Stored file is no longer available." });
      throw err;
    }
    await app.locals.audit?.record({
      req, actorId: req.ownerId, actorEmail: req.user?.email, actorRole: req.user?.role || "student",
      scope: "personal", category: "document", action: "document.downloaded",
      targetType: "document", targetId: doc._id, outcome: "success",
      metadata: { type: doc.type, version: doc.version },
    });
    res.set({
      "Content-Type": doc.mimeType,
      "Content-Disposition": `attachment; filename="${sanitizeFilename(doc.originalName)}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    });
    res.send(content);
  });

  app.delete(base + "/:docId", async (req, res) => {
    const id = req.params.docId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid document ID." });
    const objId = new ObjectId(id);
    const doc = await documents.findOne({ _id: objId, ownerId: req.ownerId });
    if (!doc) return res.status(404).json({ error: "Document not found." });

    const inUse = await applications.countDocuments({ ownerId: req.ownerId, resumeDocumentId: objId });
    if (inUse > 0) {
      return res.status(409).json({
        code: "DOCUMENT_IN_USE",
        error: `This document version is linked to ${inUse} application(s). Unlink it before deleting.`,
      });
    }

    const removed = await documents.deleteOne({ _id: objId, ownerId: req.ownerId });
    if (!removed.deletedCount) return res.status(404).json({ error: "Document not found." });
    await storage.remove(doc.storageKey);
    await app.locals.audit?.record({
      req, actorId: req.ownerId, actorEmail: req.user?.email, actorRole: req.user?.role || "student",
      scope: "personal", category: "document", action: "document.deleted",
      targetType: "document", targetId: objId, outcome: "success",
      metadata: { type: doc.type, version: doc.version },
    });
    res.sendStatus(204);
  });

  app.locals.documentStorage = storage;
  app.locals.cleanupOrphanDocuments = () => cleanupOrphanDocuments(db, storage);
}
