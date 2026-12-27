import { dashboardContext } from "./tracking.js";
import { dates, priorities, stages } from "../fields.js";
import { defaults, dueOptions, sortKeys } from "../search.js";
import { safeCacheCaptureVersion, safeCacheGet, safeCacheSet } from "./cache.js";

export function calendarDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
}

function literal(value, exact = false) {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(exact ? "^" + escaped + "$" : escaped, "i");
}

export function searchPlan(req, query = req.query) {
  const invalid = error => ({ error });
  for (const [key, value] of Object.entries(query)) {
    if ((!Object.hasOwn(defaults, key) && key !== "today") ||
        typeof value !== "string" || value.includes("\0"))
      return invalid("Unknown or repeated search parameter.");
  }
  const { q, stage, source, tags, priority, due, dateField, from, to, sort, order, page, limit } =
    { ...defaults, ...query };
  if (!Object.hasOwn(sortKeys, sort) || !["asc", "desc"].includes(order))
    return invalid("Choose a supported sort field and direction.");
  if (!/^[1-9]\d{0,5}$/.test(page) || !/^[1-9]\d{0,2}$/.test(limit) || Number(limit) > 100)
    return invalid("Use a positive page and a page size from 1 to 100.");
  if ((stage && !stages.includes(stage)) || (priority && !priorities.includes(priority)) ||
      (due && !Object.hasOwn(dueOptions, due))) return invalid("Choose a valid stage, priority and due state.");
  if (!Object.hasOwn(dates, dateField) || (from && !calendarDate(from)) ||
      (to && !calendarDate(to)) || (from && to && from > to))
    return invalid("Choose valid dates with the start on or before the end.");
  const today = query.today ?? new Intl.DateTimeFormat("sv-SE", {
    timeZone: req.user.profile?.timeZone || "UTC",
  }).format(new Date());
  if (!calendarDate(today)) return invalid("Invalid local date.");
  const terms = tags.split(",").map(tag => tag.trim()).filter(Boolean);
  if (q.length > 160 || source.length > 100 || tags.length > 420 ||
      terms.length > 12 || terms.some(tag => tag.length > 32))
    return invalid("Shorten the search or use up to 12 tags of 32 characters each.");

  const match = {};
  if (stage) match.stage = stage;
  if (priority) match.priority = priority;
  if (source.trim()) match.source = literal(source.trim(), true);
  if (terms.length) match.tags = { $all: terms.map(tag => literal(tag, true)) };
  if (q.trim()) {
    const text = literal(q.trim());
    match.$or = [{ company: text }, { role: text }];
  }
  if (from || to) {
    match[dateField] = from ? { $gte: from } : { $gt: "" };
    if (to) match[dateField].$lte = to;
  }
  const dueNow = { stage: { $ne: "Closed" }, followUp: { $gt: "", $lte: today } };
  const states = {
    now: dueNow,
    upcoming: { stage: { $ne: "Closed" }, followUp: { $gt: today } },
    none: { stage: { $ne: "Closed" }, followUp: { $in: ["", null] } },
  };
  const filter = { $match: due ? { $and: [match, states[due]] } : match };
  const direction = order === "asc" ? 1 : -1;
  const rows = [filter];
  if (sort === "priority") {
    rows.push({ $set: { priorityRank: { $indexOfArray: [priorities, "$priority"] } } });
  }
  rows.push(
    { $sort: { [sort === "priority" ? "priorityRank" : sort]: direction, _id: direction } },
  );
  return { filter, rows, page, limit, today, dueNow };
}

export async function searchApplications(collection, req, res, cache = null, db = null) {
  const { compact, ...query } = req.query;
  const { error, filter, rows, page, limit, today, dueNow } = searchPlan(req,query);
  if (error) return res.status(400).json({ error });
  rows.push(
    { $skip: (Number(page) - 1) * Number(limit) }, { $limit: Number(limit) },
    { $unset: "priorityRank" },
  );
  const userPrefix = `user:${String(req.ownerId)}:`;
  const countsKey = `${userPrefix}counts:${today}`;
  const versionBeforeRead = safeCacheCaptureVersion(cache, userPrefix);
  const cachedCounts = await safeCacheGet(cache, countsKey);
  // Match and sort before projection so the owner/date index can stop at the page boundary.
  const owner = { ownerId:req.ownerId };
  const filtered = Object.keys(filter.$match).length ? { ...owner, ...filter.$match } : owner;
  const projection = compact === "1" ?
    {company:1,role:1,stage:1,followUp:1,appliedDate:1,version:1,isDemo:1,campusDriveId:1} :
    {history:0,duplicatePair:0,createRequest:0,editRequest:0,editTimes:0,sourceKey:0};
  const [items, total, counts] = await Promise.all([
    collection.aggregate([{$match:filtered}, ...rows.slice(1), {$project:projection}],{maxTimeMS:10000}).toArray(),
    collection.countDocuments(filtered),
    cachedCounts || collection.aggregate([{$match:owner},{$group:{
      _id:null, total:{$sum:1},
      interviews:{$sum:{$cond:[{$eq:["$stage","Interview"]},1,0]}},
      offers:{$sum:{$cond:[{$eq:["$stage","Offer"]},1,0]}},
      dueNow:{$sum:{$cond:[{$and:[{$ne:["$stage","Closed"]},{$gt:["$followUp",""]},{$lte:["$followUp",today]}]},1,0]}},
    }},{$project:{_id:0}}]).next().then(row=>row || {total:0,interviews:0,offers:0,dueNow:0}),
  ]);
  if (!cachedCounts) {
    await safeCacheSet(
      cache, countsKey, counts, 30_000,
      versionBeforeRead !== null ? { prefix: userPrefix, expectedVersion: versionBeforeRead } : null,
    );
  }
  if (compact === "1" && db && items.length) {
    const ids = items.map(item=>item._id);
    const [rounds,offers] = await Promise.all([
      items.some(a=>a.campusDriveId) ? db.interviews.find({ownerId:req.ownerId,applicationId:{$in:ids},end:{$gt:new Date()}},
        {projection:{applicationId:1,end:1,status:1}}).toArray() : [],
      db.offers.find({ownerId:req.ownerId,applicationId:{$in:ids}},{projection:{applicationId:1,acceptanceStatus:1}}).toArray(),
    ]);
    await dashboardContext(db,req.ownerId,items,rounds,offers,undefined,false);
  }
  res.json({
    items: items.map(item => ({ ...item, version: item.version ?? 0 })),
    total, page: Number(page), limit: Number(limit), today,
    counts,
  });
}
