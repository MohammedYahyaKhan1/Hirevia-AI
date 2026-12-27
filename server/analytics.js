import { stages, interviewStatuses } from "../fields.js";
import { calendarDate } from "./search.js";
import { safeCacheCaptureVersion, safeCacheGet, safeCacheSet } from "./cache.js";

const countIf = condition => ({ $sum: { $cond: [condition, 1, 0] } });
const reached = stage => ({ $in: [stage, "$visited"] });
const statusIs = status => ({ $eq: ["$interviewStatus", status] });

// Round-trip the date to reject invalid legacy values and avoid inventing a date.
function parseDay(field) {
  return { $let: {
    vars: { day: { $dateFromString: { dateString: field, format: "%Y-%m-%d", onError: null, onNull: null } } },
    in: { $cond: [
      { $eq: [{ $dateToString: { date: "$$day", format: "%Y-%m-%d" } }, field] },
      "$$day", null,
    ] },
  } };
}

const milestones = {
  applications: { $sum: 1 },
  shortlisted: countIf({ $or: [reached("Screening"), "$interview", reached("Offer")] }),
  interviews: countIf("$interview"),
  offers: countIf(reached("Offer")),
};

function performance(field) {
  const label = { $trim: { input: { $ifNull: [field, ""] } } };
  return [
    { $group: { _id: { $toLower: label }, label: { $min: label }, ...milestones } },
    { $sort: { applications: -1, _id: 1 } },
    { $unset: "_id" },
  ];
}

function breakdown(field) {
  return [
    { $group: { _id: field, count: { $sum: 1 } } },
    { $sort: { _id: 1 } },
    { $project: { _id: 0, label: "$_id", count: 1 } },
  ];
}

const empty = {
  applications: 0, shortlisted: 0, interviews: 0, offers: 0,
  scheduled: 0, attended: 0, missingHistory: 0, responses: 0, meanDays: null,
};

export function analytics(collection, cache = null) {
  return async (req, res) => {
    const { from, to } = req.query;
    const valid = Object.entries(req.query).every(([key, value]) =>
      ["from", "to"].includes(key) && typeof value === "string" && calendarDate(value)) &&
      !(from && to && from > to);
    if (!valid) {
      return res.status(400).json({ error: "Use valid applied dates with the start on or before the end." });
    }
    const userPrefix = `user:${String(req.ownerId)}:`;
    const key = `${userPrefix}analytics:${from || ""}:${to || ""}`;
    const versionBeforeRead = safeCacheCaptureVersion(cache, userPrefix);
    const cached = await safeCacheGet(cache, key);
    if (cached) return res.json(cached);
    const result = await analyticsData(collection, req.ownerId, req.query);
    if (!result.error && result.summary?.applications > 0) {
      await safeCacheSet(
        cache, key, result, 30_000,
        versionBeforeRead !== null ? { prefix: userPrefix, expectedVersion: versionBeforeRead } : null,
      );
    }
    res.status(result.error ? 400 : 200).json(result);
  };
}

export async function analyticsData(collection, ownerId, query, cap) {
  const { from, to } = query;
  if (Object.entries(query).some(([key, value]) =>
    !["from", "to"].includes(key) || typeof value !== "string" || !calendarDate(value)) ||
    (from && to && from > to))
    return { error: "Use valid applied dates with the start on or before the end." };

  const range = { applied: { $ne: null } };
  if (from) range.applied.$gte = new Date(from);
  if (to) range.applied.$lte = new Date(to);
  const cohort = [{ $match: range }];
  if (cap) cohort.push({ $limit: cap + 1 });
  const [result] = await collection.aggregate([
    { $match: { ownerId } },
    { $project: {
      company: 1, source: 1, stage: 1, closedReason: 1, interviewStatus: 1,
      applied: parseDay("$appliedDate"), response: parseDay("$firstResponseDate"),
      events: { $cond: [{ $isArray: "$history" }, "$history", []] },
    } },
    // Keep one document per application, even when it re-entered a stage.
    { $set: {
      visited: { $setUnion: [["$stage"], "$events.from", "$events.to"] },
      complete: { $in: ["created", "$events.type"] },
      days: { $cond: [
        { $gte: ["$response", "$applied"] },
        { $dateDiff: { startDate: "$applied", endDate: "$response", unit: "day" } }, null,
      ] },
    } },
    { $set: { interview: { $or: [reached("Interview"), { $in: ["$interviewStatus", interviewStatuses] }] } } },
    { $facet: {
      undated: [{ $match: { applied: null } }, { $count: "count" }],
      summary: [...cohort, { $group: {
        _id: null, ...milestones, scheduled: countIf(statusIs("Scheduled")),
        attended: countIf(statusIs("Attended")), missingHistory: countIf({ $not: ["$complete"] }),
        responses: countIf({ $ne: ["$days", null] }), meanDays: { $avg: "$days" },
      } }, { $unset: "_id" }],
      monthly: [...cohort, ...breakdown({ $dateToString: { format: "%Y-%m", date: "$applied" } })],
      stageMix: [...cohort, ...breakdown("$stage")],
      closedReasons: [...cohort, { $match: { stage: "Closed" } },
        ...breakdown({ $ifNull: ["$closedReason", ""] })],
      companies: [...cohort, ...performance("$company")],
      sources: [...cohort, ...performance("$source")],
    } },
  ]).toArray();

  const summary = result.summary[0] ?? empty;
  const rate = count => summary.applications ? 100 * count / summary.applications : null;
  return {
    from: from ?? null, to: to ?? null, undated: result.undated[0]?.count ?? 0,
    summary: { ...summary, shortlistRate: rate(summary.shortlisted),
      interviewRate: rate(summary.interviews), offerRate: rate(summary.offers) },
    monthly: result.monthly,
    stageMix: stages.map(label => ({ label, count: result.stageMix.find(s => s.label === label)?.count ?? 0 })),
    closedReasons: result.closedReasons, companies: result.companies, sources: result.sources,
  };
}
