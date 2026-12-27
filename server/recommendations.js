import { ObjectId } from "mongodb";
import { DEFAULT_WEIGHTS, SCORE_LABEL, rankRecommendations, validateWeights } from "./recommendationEngine.js";

export function installRecommendations(app, db) {
  const { users, jobListings, savedJobs, dismissedRecommendations } = db;
  const base = "/api/recommendations";

  app.get(base, async (req, res) => {
    const now = new Date();
    const includeDismissed = req.query.includeDismissed === "1" || req.query.includeDismissed === "true";
    const weights = req.user.recommendationWeights || DEFAULT_WEIGHTS;

    const [activeListings, dismissedRows, savedRows] = await Promise.all([
      jobListings.find({ $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] }).toArray(),
      dismissedRecommendations.find({ ownerId: req.ownerId }).toArray(),
      savedJobs.find({ ownerId: req.ownerId }).toArray(),
    ]);

    const dismissedSet = new Set(dismissedRows.map((d) => String(d.listingId)));
    const savedSet = new Map(savedRows.map((s) => [String(s.listingId), String(s._id)]));

    const eligiblePool = includeDismissed
      ? activeListings
      : activeListings.filter((l) => !dismissedSet.has(String(l._id)));

    const ranked = rankRecommendations(req.user.profile || {}, eligiblePool, weights);

    res.json({
      scoreLabel: SCORE_LABEL,
      weights,
      dismissedCount: dismissedSet.size,
      items: ranked.map(({ listing, totalScore, scoreLabel, breakdown, eligibility, unknownFields, unmetCriteria }) => ({
        listingId: String(listing._id),
        company: listing.company,
        role: listing.role,
        location: listing.location || "",
        workMode: listing.workMode || "any",
        salary: listing.salary || null,
        eligibilityText: listing.eligibility || "",
        sourceUrl: listing.sourceUrl || "",
        skillLabels: listing.skillLabels || [],
        expiresAt: listing.expiresAt || null,
        dismissed: dismissedSet.has(String(listing._id)),
        savedId: savedSet.get(String(listing._id)) || null,
        totalScore,
        scoreLabel,
        breakdown,
        eligibility,
        unknownFields,
        unmetCriteria,
      })),
    });
  });

  app.put(base + "/weights", async (req, res) => {
    const { value, error } = validateWeights(req.body);
    if (error) return res.status(400).json({ error });
    await users.updateOne(
      { _id: req.ownerId, role: "student", emailVerified: true },
      { $set: { recommendationWeights: value } },
    );
    res.json({ weights: value });
  });

  app.post(base + "/:listingId/dismiss", async (req, res) => {
    const id = req.params.listingId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid listing ID." });
    const listingId = new ObjectId(id);
    const exists = await jobListings.findOne({ _id: listingId }, { projection: { _id: 1 } });
    if (!exists) return res.status(404).json({ error: "Job listing not found." });
    await dismissedRecommendations.updateOne(
      { ownerId: req.ownerId, listingId },
      { $setOnInsert: { _id: new ObjectId(), ownerId: req.ownerId, listingId, createdAt: new Date() } },
      { upsert: true },
    );
    res.json({ dismissed: true });
  });

  app.delete(base + "/:listingId/dismiss", async (req, res) => {
    const id = req.params.listingId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid listing ID." });
    await dismissedRecommendations.deleteOne({ ownerId: req.ownerId, listingId: new ObjectId(id) });
    res.sendStatus(204);
  });
}
