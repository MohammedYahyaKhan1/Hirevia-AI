import { createHash, randomBytes } from "node:crypto";
import { ObjectId } from "mongodb";
import { rateLimit } from "express-rate-limit";
import { normalizeListing } from "./jobFeed.js";
import { findDuplicate } from "./duplicates.js";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function publicToken(doc) {
  return {
    id: String(doc._id),
    label: doc.label,
    scopes: doc.scopes || ["jobs:save"],
    createdAt: doc.createdAt,
    expiresAt: doc.expiresAt,
    revokedAt: doc.revokedAt || null,
    lastUsedAt: doc.lastUsedAt || null,
  };
}

export function installExtensionRoutes(app, db, { authenticate } = {}) {
  const { extensionTokens, users, jobListings, savedJobs, applications } = db;
  const limit = rateLimit({
    windowMs: 60000,
    limit: 30,
    message: { error: "Too many extension requests. Wait a minute and try again." },
  });

  // Limited Bearer-token endpoint for the MV3 extension (no session cookies needed).
  app.post("/api/extension/save-job", limit, async (req, res) => {
    const authHeader = req.get("authorization") || "";
    const match = authHeader.match(/^Bearer\s+(slx_[a-f0-9]{64})$/i);
    if (!match) {
      return res.status(401).json({ error: "Valid extension authorization token required." });
    }
    const tokenHash = sha256(match[1]);
    const now = new Date();
    const tokenDoc = await extensionTokens.findOne({
      tokenHash,
      revokedAt: null,
      expiresAt: { $gt: now },
      scopes: "jobs:save",
    });
    if (!tokenDoc) {
      return res.status(401).json({ error: "Extension token is expired or revoked." });
    }
    const user = await users.findOne(
      { _id: tokenDoc.ownerId },
      { projection: { role: 1, emailVerified: 1 } },
    );
    if (!user || user.role !== "student" || user.emailVerified !== true) {
      return res.status(401).json({ error: "Account is no longer authorized." });
    }

    const normalized = normalizeListing(req.body, "browser-extension");
    if (!normalized) {
      return res.status(400).json({ error: "Enter both company and role to save a job." });
    }
    const notes = typeof req.body?.notes === "string" ? req.body.notes.trim().slice(0, 1000) : "";

    await extensionTokens.updateOne({ _id: tokenDoc._id }, { $set: { lastUsedAt: now } });

    // Reuse feature 24 deduplicated jobListings + savedJobs
    const listing = await jobListings.findOneAndUpdate(
      { dedupeKey: normalized.dedupeKey },
      {
        $set: { ...normalized, updatedAt: now },
        $setOnInsert: { _id: new ObjectId(), importedAt: now },
      },
      { upsert: true, returnDocument: "after" },
    );

    const existingSaved = await savedJobs.findOne({ ownerId: tokenDoc.ownerId, listingId: listing._id });
    const snapshot = {
      company: listing.company,
      role: listing.role,
      location: listing.location || "",
      workMode: listing.workMode || "any",
      sourceUrl: listing.sourceUrl || "",
      salary: listing.salary || null,
      eligibility: listing.eligibility || "",
      expiresAt: listing.expiresAt || null,
      skillLabels: listing.skillLabels || [],
    };
    const saved = await savedJobs.findOneAndUpdate(
      { ownerId: tokenDoc.ownerId, listingId: listing._id },
      {
        $set: { listingSnapshot: snapshot, updatedAt: now, ...(notes ? { notes } : {}) },
        $setOnInsert: {
          _id: new ObjectId(),
          ownerId: tokenDoc.ownerId,
          listingId: listing._id,
          ...(!notes ? { notes: "" } : {}),
          trackedApplicationId: null,
          createdAt: now,
        },
      },
      { upsert: true, returnDocument: "after" },
    );

    // Reuse feature 09 duplicate detection against existing applications
    const duplicateApplication = await findDuplicate(applications, tokenDoc.ownerId, {
      company: listing.company,
      role: listing.role,
      requisitionId: listing.externalId || "",
      jobUrl: listing.sourceUrl || "",
    });

    res.status(existingSaved ? 200 : 201).json({
      duplicate: Boolean(existingSaved),
      listingId: String(listing._id),
      savedId: String(saved._id),
      duplicateApplication: duplicateApplication
        ? {
            id: String(duplicateApplication._id),
            company: duplicateApplication.company,
            role: duplicateApplication.role,
            stage: duplicateApplication.stage,
          }
        : null,
    });
  });

  // Token management routes use standard cookie authentication & verified student check.
  const requireStudent = [
    authenticate,
    (req, res, next) => {
      if (req.user.emailVerified !== true) return res.status(403).json({ error: "Verify your email to continue." });
      if (req.user.role !== "student") return res.status(403).json({ error: "Student account required." });
      next();
    },
  ];

  app.get("/api/extension/tokens", ...requireStudent, async (req, res) => {
    const rows = await extensionTokens.find({ ownerId: req.ownerId }).sort({ createdAt: -1 }).limit(30).toArray();
    res.json({ items: rows.map(publicToken) });
  });

  app.post("/api/extension/tokens", ...requireStudent, async (req, res) => {
    const label = typeof req.body?.label === "string" ? req.body.label.trim() : "";
    if (!label || label.length > 80) {
      return res.status(400).json({ error: "Enter a token label (1–80 characters)." });
    }
    const days = req.body?.expiresInDays === undefined ? 30 : Number(req.body.expiresInDays);
    if (!Number.isInteger(days) || days < 1 || days > 90) {
      return res.status(400).json({ error: "Expiry must be 1 to 90 days." });
    }
    const rawToken = "slx_" + randomBytes(32).toString("hex");
    const now = new Date();
    const record = {
      _id: new ObjectId(),
      ownerId: req.ownerId,
      label,
      tokenHash: sha256(rawToken),
      scopes: ["jobs:save"],
      createdAt: now,
      expiresAt: new Date(now.getTime() + days * 86400000),
      revokedAt: null,
      lastUsedAt: null,
    };
    await extensionTokens.insertOne(record);
    res.status(201).json({ ...publicToken(record), token: rawToken });
  });

  app.delete("/api/extension/tokens/:tokenId", ...requireStudent, async (req, res) => {
    const id = req.params.tokenId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid token ID." });
    const updated = await extensionTokens.findOneAndUpdate(
      { _id: new ObjectId(id), ownerId: req.ownerId, revokedAt: null },
      { $set: { revokedAt: new Date() } },
      { returnDocument: "after" },
    );
    if (!updated) return res.status(404).json({ error: "Active token not found." });
    res.sendStatus(204);
  });
}
