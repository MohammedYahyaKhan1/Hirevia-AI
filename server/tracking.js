import { createHash } from "node:crypto";
import { DateTime } from "luxon";
import { safeCacheInvalidate } from "./cache.js";
import { queued } from "./calendarSync.js";

// A partial unique index protects retries without imposing constraints on old rows.
export async function createOnce(collection, record, identity) {
  const sourceKey = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  const filter = { ownerId: record.ownerId, sourceKey };
  try {
    await collection.updateOne(filter, { $setOnInsert: record }, { upsert: true });
  } catch (err) {
    if (err.code !== 11000) throw err;
  }
  const saved = await collection.findOne(filter);
  if (!saved) throw Error("Concurrent change. Reload and retry.");
  return saved;
}

// Compare the current stage in Mongo so a late interview never overwrites an
// offer, closed application or concurrent manual edit. Keep private fields intact.
export async function activity(app, db, ownerId, applicationId, key, label, stage, at = new Date()) {
  const allowed = stage === "Offer" ? ["Applied","Screening","Interview"] :
    stage === "Interview" ? ["Applied","Screening"] : stage === "Screening" ? ["Applied"] : [];
  const advance = { $in: ["$stage", allowed] };
  const version = { $add: [{ $ifNull: ["$version", 0] }, { $cond: [advance, 1, 0] }] };
  const next = { $cond: [advance, stage || null, "$stage"] };
  await db.applications.updateOne({ _id: applicationId, ownerId, "history.key": { $ne: key } }, [
    { $set: { stage: next, version, ...(stage === "Offer" && { hasTrackedOffer: true }), updatedAt: { $max: ["$updatedAt", at] },
      history: { $concatArrays: [{ $ifNull: ["$history", []] }, [{
        type: { $cond: [advance, "stageChanged", "activity"] }, key: { $literal: key },
        label: { $literal: label }, from: "$stage", to: next, at, version, actorId: ownerId,
      }]] } } },
  ]);
  await safeCacheInvalidate(app.locals.cache, "user:" + ownerId + ":");
}

export async function demoApplication(app, db, notification, zone) {
  const { ownerId, sample, _id } = notification;
  const now = new Date(sample.applied || Date.now());
  const record = await createOnce(db.applications, {
    ownerId, notificationId: _id, isDemo: true, company: sample.company + " (Demo)",
    role: sample.role, stage: "Applied", source: "Demo notification", tags: [],
    appliedDate: DateTime.fromJSDate(now, { zone }).toISODate(), createdAt: now, updatedAt: now,
    version: 1, history: [{ type: "created", from: null, to: "Applied", at: now, actorId: ownerId, version: 1 }],
  }, ["notification", _id]);
  await safeCacheInvalidate(app.locals.cache, "user:" + ownerId + ":");
  return record;
}

export async function campusRound(app, db, registration, slot) {
  const ownerId = registration.studentId, applicationId = registration.trackerApplicationId;
  if (!applicationId || !await db.applications.findOne({ _id: applicationId, ownerId }, { projection: { _id: 1 } })) return;
  const user = await db.users.findOne({ _id: ownerId }, { projection: { calendar: 1, "profile.timeZone": 1 } });
  const status = { present: "Completed", absent: "Missed", scheduled: "Scheduled" }[slot.attendance];
  const record = await createOnce(db.interviews, {
    ownerId, applicationId, campusScheduleId: slot._id, round: slot.round,
    start: slot.start, end: slot.end, timeZone: user?.profile?.timeZone || "UTC",
    location: slot.location, meetingLink: slot.meetingLink, mode: slot.meetingLink ? "Online" : "In person",
    status, version: 1, createdAt: slot.createdAt, updatedAt: slot.updatedAt, ...queued(user?.calendar),
  }, ["campus", slot._id]);
  await db.interviews.updateOne({ _id: record._id, ownerId, status: { $ne: status }, updatedAt: { $lte: slot.updatedAt } },
    { $set: { status, updatedAt: slot.updatedAt, ...queued(user?.calendar) }, $inc: { version: 1 } });
  await activity(app, db, ownerId, applicationId, "campus:" + slot._id + ":" + Number(slot.updatedAt),
    slot.round + " - " + status, "Interview", slot.updatedAt);
}

export async function registrationDeadlines(db, ownerId) {
  const institutions = await db.memberships.distinct("institutionId", { userId: ownerId, role: "student", status: "active" });
  if (!institutions.length) return [];
  const registered = await db.driveApplications.distinct("driveId", { studentId: ownerId });
  return db.campusDrives.find({ institutionId: { $in: institutions }, status: "open",
    _id: { $nin: registered }, deadline: { $type: "date" } },
    { projection: { companyName: 1, role: 1, deadline: 1 } }).toArray();
}

export async function dashboardContext(db, ownerId, items, interviews, offers, scheduledIds, includeDeadlines = true) {
  const campusIds = items.filter(a=>a.campusDriveId);
  const [registrations, results, deadlines, savedSamples] = await Promise.all([
    campusIds.length ? db.driveApplications.find({ studentId: ownerId, trackerApplicationId: {$in:campusIds.map(a=>a._id)} }, { projection: {
      trackerApplicationId: 1, driveId: 1, status: 1, shortlistStatus: 1, driveSnapshot: 1, "decisionSnapshot.status": 1,
    } }).toArray() : [],
    campusIds.length ? db.driveResults.find({ studentId: ownerId, published: true, driveId:{$in:campusIds.map(a=>a.campusDriveId)} }, { projection: { driveApplicationId: 1, outcome: 1 } }).toArray() : [],
    includeDeadlines ? registrationDeadlines(db, ownerId) : [],
    includeDeadlines ? db.notifications.find({ownerId, demo:true, hidden:{$ne:true}, archived:{$ne:true}, starred:true,
      "sample.status":"Open","sample.deadline":{$type:"date"}}, {projection:{sample:1}}).toArray() : [],
  ]);
  const byApp = new Map(registrations.map(r => [String(r.trackerApplicationId), r]));
  const published = new Map(results.map(r => [String(r.driveApplicationId), r.outcome]));
  const slots = scheduledIds || new Set(interviews.filter(i => ["Scheduled","Rescheduled","Pending"].includes(i.status) && i.end > new Date())
    .map(i => String(i.applicationId)));
  const decisions = new Map();
  for (const offer of offers) {
    const id = String(offer.applicationId);
    if (!decisions.has(id)) decisions.set(id, new Set());
    decisions.get(id).add(offer.acceptanceStatus || "Pending");
  }
  for (const item of items) {
    const id = String(item._id);
    const r = byApp.get(id);
    if (r && String(r.driveId) === String(item.campusDriveId)) {
      const state = published.get(String(r._id)) || r.shortlistStatus;
      item.campus = { ...r.driveSnapshot, eligibilityStatus: r.decisionSnapshot?.status,
        status: r.status === "withdrawn" ? "Withdrawn" :
          ["selected","rejected","waitlisted","on_hold"].includes(state) ? state[0].toUpperCase() + state.slice(1).replace("_"," ") :
          slots.has(id) ? "Interview Scheduled" : state === "shortlisted" ? "Shortlisted" : "Registered" };
    }
    if (decisions.has(id)) item.offerDecisions = [...decisions.get(id)];
  }
  return deadlines.concat(savedSamples.map(n=>({_id:n._id, isDemo:true, companyName:n.sample.company+" (Demo)",
    role:n.sample.role, deadline:n.sample.deadline})));
}

export async function offerDecision(app, db, offer) {
  const { ownerId, _id, applicationId, acceptanceStatus, version } = offer;
  await activity(app, db, ownerId, applicationId, "offer:" + _id + ":edit:" + version,
    "Offer - " + acceptanceStatus, "Offer", offer.updatedAt);
  await db.notifications.updateMany({ ownerId, offerId: String(_id) },
    { $set: { decision: acceptanceStatus, readAt: new Date() } });
  await app.locals.notifications?.notify({ ownerId, category: "applicationUpdates", applicationId,
    offerId: _id, decision: acceptanceStatus, title: offer.company + " offer " + acceptanceStatus.toLowerCase(),
    body: offer.role, link: "/#view=offers", skipEmail: true, dedupeKey: "decision:" + _id + ":" + version }).catch(()=>{});
}
