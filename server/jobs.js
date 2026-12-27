import { submitted } from "./inbox.js";
import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { rateLimit } from "express-rate-limit";
import { httpJsonFeed, normalizeListing } from "./jobFeed.js";
import { normalizeSkill } from "./skillGap.js";

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const sha256 = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

function isExpired(doc, now = new Date()) {
  return Boolean(doc?.expiresAt && new Date(doc.expiresAt) <= now);
}

function snapshotOf(listing) {
  return {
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
}

function publicListing(doc, saved = null, now = new Date()) {
  return {
    id: String(doc._id),
    sourceName: doc.sourceName,
    company: doc.company,
    role: doc.role,
    skills: doc.skills || [],
    skillLabels: doc.skillLabels || [],
    location: doc.location || "",
    workMode: doc.workMode || "any",
    salary: doc.salary || null,
    eligibility: doc.eligibility || "",
    sourceUrl: doc.sourceUrl || "",
    description: doc.description || "",
    expiresAt: doc.expiresAt || null,
    expired: isExpired(doc, now),
    saved: saved
      ? {
          id: String(saved._id),
          notes: saved.notes || "",
          trackedApplicationId: saved.trackedApplicationId ? String(saved.trackedApplicationId) : null,
        }
      : null,
  };
}

export function installJobs(app, db, { jobFeed, env = process.env } = {}) {
  const { jobListings, savedJobs, applications } = db;
  const feed = jobFeed || httpJsonFeed(env);
  const base = "/api/jobs";
  const importLimit = rateLimit({
    windowMs: 60000,
    limit: 10,
    message: { error: "Too many feed import requests. Wait a minute and try again." },
  });

  app.get(base, async (req, res) => {
    const now = new Date();
    const { q = "", workMode = "", skill = "", location = "", includeExpired = "" } = req.query;
    const page = Math.max(1, Math.min(9999, Number(req.query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 20));
    if (!Number.isInteger(page) || !Number.isInteger(limit)) {
      return res.status(400).json({ error: "Invalid pagination values." });
    }
    const filter = {};
    if (includeExpired !== "1" && includeExpired !== "true") {
      filter.$or = [{ expiresAt: null }, { expiresAt: { $gt: now } }];
    }
    if (workMode && ["remote", "hybrid", "onsite", "any"].includes(workMode)) {
      filter.workMode = workMode;
    }
    if (typeof skill === "string" && skill.trim()) {
      filter.skills = normalizeSkill(skill.trim());
    }
    if (typeof location === "string" && location.trim()) {
      filter.location = new RegExp(escapeRegex(location.trim().slice(0, 100)), "i");
    }
    if (typeof q === "string" && q.trim()) {
      const rx = new RegExp(escapeRegex(q.trim().slice(0, 120)), "i");
      const qOr = [{ company: rx }, { role: rx }, { location: rx }, { skillLabels: rx }];
      if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, { $or: qOr }];
        delete filter.$or;
      } else {
        filter.$or = qOr;
      }
    }

    const [total, rows] = await Promise.all([
      jobListings.countDocuments(filter),
      jobListings.find(filter).sort({ updatedAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    ]);

    const listingIds = rows.map((r) => r._id);
    const savedRows = listingIds.length
      ? await savedJobs.find({ ownerId: req.ownerId, listingId: { $in: listingIds } }).toArray()
      : [];
    const savedMap = new Map(savedRows.map((s) => [String(s.listingId), s]));

    res.json({
      items: rows.map((r) => publicListing(r, savedMap.get(String(r._id)) || null, now)),
      total,
      page,
      limit,
      feed: { name: feed.name, configured: Boolean(feed.configured) },
    });
  });

  app.post(base + "/import", importLimit, async (req, res) => {
    let rawItems;
    try {
      rawItems = await feed.fetchListings();
    } catch {
      return res.status(502).json({ error: "Unable to fetch job listings from feed right now." });
    }
    const now = new Date();
    const ops = [];
    let skipped = 0;
    for (const raw of rawItems) {
      const normalized = normalizeListing(raw, feed.name);
      if (!normalized) {
        skipped++;
        continue;
      }
      ops.push({
        updateOne: {
          filter: { dedupeKey: normalized.dedupeKey },
          update: {
            $set: { ...normalized, updatedAt: now },
            $setOnInsert: { _id: new ObjectId(), importedAt: now },
          },
          upsert: true,
        },
      });
    }
    let imported = 0;
    let updated = 0;
    if (ops.length) {
      const result = await jobListings.bulkWrite(ops, { ordered: false });
      imported = result.upsertedCount || 0;
      updated = result.modifiedCount || 0;
    }
    res.json({
      imported,
      updated,
      skipped,
      totalProcessed: ops.length,
      totalCatalog: await jobListings.countDocuments(),
    });
  });

  app.get(base + "/saved", async (req, res) => {
    const now = new Date();
    const savedRows = await savedJobs.find({ ownerId: req.ownerId }).sort({ createdAt: -1 }).toArray();
    const ids = savedRows.map((s) => s.listingId);
    const listings = ids.length
      ? await jobListings.find({ _id: { $in: ids } }).toArray()
      : [];
    const byId = new Map(listings.map((l) => [String(l._id), l]));

    const items = savedRows.map((s) => {
      const live = byId.get(String(s.listingId));
      const source = live || s.listingSnapshot || {};
      return {
        id: String(s._id),
        listingId: String(s.listingId),
        notes: s.notes || "",
        trackedApplicationId: s.trackedApplicationId ? String(s.trackedApplicationId) : null,
        listingRemoved: !live,
        expired: isExpired(source, now),
        company: source.company || "Unknown company",
        role: source.role || "Unknown role",
        location: source.location || "",
        workMode: source.workMode || "any",
        salary: source.salary || null,
        eligibility: source.eligibility || "",
        sourceUrl: source.sourceUrl || "",
        skillLabels: source.skillLabels || [],
        expiresAt: source.expiresAt || null,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      };
    });
    res.json({ items });
  });

  app.post(base + "/:listingId/save", async (req, res) => {
    const id = req.params.listingId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid listing ID." });
    const listing = await jobListings.findOne({ _id: new ObjectId(id) });
    if (!listing) return res.status(404).json({ error: "Job listing not found." });

    const notes = typeof req.body?.notes === "string" ? req.body.notes.trim().slice(0, 1000) : "";
    const now = new Date();
    const doc = await savedJobs.findOneAndUpdate(
      { ownerId: req.ownerId, listingId: listing._id },
      {
        $set: { listingSnapshot: snapshotOf(listing), updatedAt: now },
        $setOnInsert: {
          _id: new ObjectId(),
          ownerId: req.ownerId,
          listingId: listing._id,
          notes,
          trackedApplicationId: null,
          createdAt: now,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    res.status(201).json({
      id: String(doc._id),
      listingId: String(doc.listingId),
      notes: doc.notes || "",
      trackedApplicationId: doc.trackedApplicationId ? String(doc.trackedApplicationId) : null,
    });
  });

  app.patch(base + "/saved/:savedId", async (req, res) => {
    const id = req.params.savedId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid saved job ID." });
    if (typeof req.body?.notes !== "string" || req.body.notes.length > 1000) {
      return res.status(400).json({ error: "Notes must be 1,000 characters or fewer." });
    }
    const updated = await savedJobs.findOneAndUpdate(
      { _id: new ObjectId(id), ownerId: req.ownerId },
      { $set: { notes: req.body.notes.trim(), updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    if (!updated) return res.status(404).json({ error: "Saved job not found." });
    res.json({ id: String(updated._id), notes: updated.notes });
  });

  app.delete(base + "/saved/:savedId", async (req, res) => {
    const id = req.params.savedId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid saved job ID." });
    const result = await savedJobs.deleteOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!result.deletedCount) return res.status(404).json({ error: "Saved job not found." });
    res.sendStatus(204);
  });

  app.post(base + "/:listingId/track", async (req, res) => {
    const id = req.params.listingId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid listing ID." });
    if (req.body?.confirm !== true) {
      return res.status(400).json({ error: "Confirm tracking this job to create an application." });
    }
    const listingId = new ObjectId(id);
    const live = await jobListings.findOne({ _id: listingId });
    const existingSaved = await savedJobs.findOne({ ownerId: req.ownerId, listingId });
    const source = live || existingSaved?.listingSnapshot;
    if (!source) return res.status(404).json({ error: "Job listing not found." });

    const createKey = sha256(["job-track", String(req.ownerId), String(listingId)]);
    const payloadDigest = sha256(["job-track-payload", String(listingId)]);
    const alreadyTracked = await applications.findOne({
      ownerId: req.ownerId,
      "createRequest.key": createKey,
    });
    if (alreadyTracked) {
      await savedJobs.updateOne(
        { ownerId: req.ownerId, listingId },
        {
          $set: { trackedApplicationId: alreadyTracked._id, listingSnapshot: snapshotOf(source), updatedAt: new Date() },
          $setOnInsert: { _id: new ObjectId(), ownerId: req.ownerId, listingId, notes: "", createdAt: new Date() },
        },
        { upsert: true },
      );
      return res.status(200).json({ duplicate: true, applicationId: String(alreadyTracked._id) });
    }

    const now = new Date();
    const record = {
      _id: new ObjectId(),
      ownerId: req.ownerId,
      company: source.company,
      role: source.role,
      stage: "Applied",
      closedReason: "",
      interviewStatus: "",
      priority: "",
      source: live?.sourceName || "Saved job",
      jobUrl: source.sourceUrl || "",
      requisitionId: live?.externalId || "",
      notes: existingSaved?.notes || "",
      tags: [],
      appliedDate: now.toISOString().slice(0, 10),
      deadline: "",
      firstResponseDate: "",
      followUp: "",
      assessmentDate: "",
      offerDeadline: "",
      createdAt: now,
      updatedAt: now,
      version: 1,
      createRequest: { key: createKey, payload: payloadDigest },
      history: [{
        type: "created",
        from: null,
        to: "Applied",
        at: now,
        actorId: req.ownerId,
        version: 1,
        closedReason: "",
      }],
    };

    let appId = record._id;
    let duplicate = false;
    try {
      await applications.insertOne(record);
    } catch (err) {
      if (err.code === 11000) {
        const raced = await applications.findOne({ ownerId: req.ownerId, "createRequest.key": createKey });
        if (raced) {
          appId = raced._id;
          duplicate = true;
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }

    await savedJobs.updateOne(
      { ownerId: req.ownerId, listingId },
      {
        $set: { trackedApplicationId: appId, listingSnapshot: snapshotOf(source), updatedAt: now },
        $setOnInsert: { _id: new ObjectId(), ownerId: req.ownerId, listingId, notes: "", createdAt: now },
      },
      { upsert: true },
    );
    if (!duplicate) await submitted(app,record);
    res.status(duplicate ? 200 : 201).json({ duplicate, applicationId: String(appId) });
  });
}
