import { openStatuses } from "../interviewRounds.js";
import { ObjectId } from "mongodb";
import { createHash, randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import { defaultTargets, progress } from "./goals.js";
import { preferences } from "./reminders.js";
import { calendarDate } from "./search.js";

const sources = {
  followUp: "Follow-up", deadline: "Application deadline",
  assessmentDate: "Assessment", offerDeadline: "Offer deadline",
};
const userFields = { role: 1, emailVerified: 1, email: 1, goals: 1, reminders: 1,
  "profile.timeZone": 1, "profile.notificationPreferences": 1 };
const attemptsLimit = 4;

// Quiet hours are a local, half-open interval which may span midnight.
function allowedAt(at, { quietStart, quietEnd }) {
  const clock = at.toFormat("HH:mm");
  const overnight = quietStart > quietEnd;
  const quiet = overnight ? clock >= quietStart || clock < quietEnd :
    clock >= quietStart && clock < quietEnd;
  if (!quiet) return at;
  const day = overnight && clock >= quietStart ? at.plus({ days: 1 }) : at;
  const [hour, minute] = quietEnd.split(":").map(Number);
  return day.set({ hour, minute, second: 0, millisecond: 0 });
}

async function plan(db, user, now, event) {
  const jobs = new Map();
  if (!user?.reminders?.enabled || user.role !== "student" || !user.emailVerified) return jobs;
  const prefs = preferences(user);
  const zone = prefs.timeZone;
  const local = DateTime.fromJSDate(now, { zone });
  if (!local.isValid) return jobs;
  const ownerId = user._id;
  function add(event, occurrence, label, text, at, expires) {
    if (!at.isValid || !expires.isValid) return;
    const due = allowedAt(at, prefs);
    if (expires <= local || due >= expires) return;
    for (const channel of ["email", "inApp"]) {
      if (!prefs[channel]) continue;
      const _id = createHash("sha256").update(JSON.stringify([ownerId, event, occurrence, channel])).digest("hex");
      jobs.set(_id, { _id, ownerId, event, occurrence, label, text, channel, due: due.toJSDate() });
    }
  }

  const projection = { company: 1, role: 1, stage: 1, appliedDate: 1, followUp: 1,
    deadline: 1, assessmentDate: 1, offerDeadline: 1, campusDriveId: 1 };
  // Delivery checks one source. Only a full scan or a goals summary needs multiple applications.
  const [kind, id] = event?.split("/") ?? [];
  const matches = source => !kind || kind === source;
  const rounds = prefs.applicationReminders && matches("interview") ?
    await db.interviews.find({ ownerId, status: { $in: openStatuses }, end: { $gt: now },
      ...(id && { _id: new ObjectId(id) }) },
      { projection: { applicationId: 1, start: 1, end: 1, round: 1 } }).toArray() : [];
  if (kind === "interview" && !rounds.length) return jobs;
  const appFilter = { ownerId };
  if (id) appFilter._id = kind === "interview" ? rounds[0].applicationId : new ObjectId(id);
  if (kind === "daily" || kind === "weekly") {
    appFilter.appliedDate = { $gte: local.minus({ days: 7 }).toISODate(), $lte: local.toISODate() };
  }
  const apps = await db.applications.find(appFilter, { projection }).toArray();
  if (prefs.applicationReminders && (!kind || id)) {
    const linkedOffers = new Set(db.offers ? (await db.offers.distinct("applicationId",{ownerId})).map(String) : []);
    const active = new Map();
    for (const item of apps) {
      const name = item.company + " / " + item.role;
      active.set(String(item._id), name);
      if (item.stage === "Closed") continue;
      for (const [field, label] of Object.entries(sources)) {
        if (field === "offerDeadline" && linkedOffers.has(String(item._id))) continue;
        if (!matches(field) || (field === "deadline" && item.campusDriveId)) continue;
        const date = item[field];
        if (typeof date !== "string" || !calendarDate(date) || date < local.toISODate()) continue;
        const day = DateTime.fromISO(date, { zone });
        add(field + "/" + item._id, date, label + " - " + name, label + " for " + name + " on " + date + ".",
          day.set({ hour: 9 }).minus({ minutes: prefs.leadMinutes }), day.plus({ days: 1 }));
      }
    }
    for (const round of rounds) {
      const name = active.get(String(round.applicationId));
      if (!name) continue;
      const start = DateTime.fromJSDate(round.start, { zone });
      add("interview/" + round._id, round.start.toISOString(), "Interview - " + name,
        name + " / " + round.round + " starts " + start.toFormat("yyyy-MM-dd HH:mm") + " (" + zone + ").",
        start.minus({ minutes: prefs.leadMinutes }),
        DateTime.min(start.plus({ minutes: 1 }), DateTime.fromJSDate(round.end, { zone })));
    }
    if (db.offers && (matches("offer") || matches("offerDeadline"))) {
      const offerFilter = {
        ownerId,
        acceptanceStatus: { $in: [null, "", "Pending"] },
        acceptanceDeadline: { $gte: local.toISODate() },
        ...(kind === "offer" && id ? { _id: new ObjectId(id) } : {}),
      };
      const offerRows = await db.offers.find(offerFilter,
        { projection: { company: 1, role: 1, applicationId: 1, acceptanceDeadline: 1 } }).toArray();
      for (const offer of offerRows) {
        if (!active.has(String(offer.applicationId)) && !await db.applications.findOne({_id:offer.applicationId,ownerId})) continue;
        const date = offer.acceptanceDeadline;
        if (typeof date !== "string" || !calendarDate(date) || date < local.toISODate()) continue;
        const name = offer.company + " / " + offer.role;
        const day = DateTime.fromISO(date, { zone });
        add("offer/" + offer._id, date, "Offer acceptance deadline - " + name,
          "Offer acceptance deadline for " + name + " on " + date + ".",
          day.set({ hour: 9 }).minus({ minutes: prefs.leadMinutes }), day.plus({ days: 1 }));
      }
    }
  }

  const day = local.startOf("day");
  const targets = user.goals ?? defaultTargets;
  if (matches("daily") && prefs.daily) {
    const s = await progress(apps, targets, zone, now, true);
    if (s.dailyRemaining) add("daily", s.today, "Daily target",
      s.daily + " of " + targets.daily + " applications today. " + s.dailyRemaining + " to go.",
      day.set({ hour: 17 }), day.plus({ days: 1 }));
  }
  if (matches("weekly") && prefs.weekly && day.weekday === 1) {
    const s = await progress(apps, targets, zone, day.minus({ days: 1 }).toJSDate(), true);
    add("weekly", s.monday, "Weekly summary",
      "Week of " + s.monday + ": " + s.weekly + (s.weekly === 1 ? " application." : " applications.") + " Weekly target: " + targets.weekly + ".",
      day.set({ hour: 9 }), day.plus({ days: 1 }));
  }
  return jobs;
}

export function scheduler(db, mailbox, clock = () => new Date(), { onDeliver } = {}) {
  const jobs = db.reminderJobs;
  const unlocked = now => ({ $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] });

  async function schedule() {
    const now = clock();
    const owners = db.users.find({ "reminders.enabled": true }, { projection: userFields });
    // Include disabled and deleted owners while they still have queued work.
    const pending = new Map((await jobs.distinct("ownerId", { state: "pending" })).map(id => [String(id), id]));
    for await (const user of owners) {
      const ownerId = user._id;
      pending.delete(String(ownerId));
      const desired = await plan(db, user, now);
      const existing = await jobs.find({ ownerId, $or: [
        { state: "pending" }, { _id: { $in: [...desired.keys()] } },
      ] }, { projection: { state: 1, due: 1, label: 1 } }).toArray();
      const writes = [];
      for (const row of existing) {
        const target = desired.get(row._id);
        desired.delete(row._id);
        const filter = { _id: row._id, ownerId, state: row.state, ...unlocked(now) };
        if (!target && row.state === "pending") {
          writes.push({ updateOne: { filter, update: { $set: { state: "cancelled" } } } });
        } else if (target && (row.state === "cancelled" || (row.state === "pending" && +row.due !== +target.due))) {
          writes.push({ updateOne: { filter, update: { $set: {
            state: "pending", next: target.due, due: target.due, label: target.label,
          } } } });
        } else if (target && row.state === "pending" && row.label !== target.label) {
          writes.push({ updateOne: { filter, update: { $set: { label: target.label } } } });
        }
      }
      for (const { text, ...job } of desired.values()) {
        writes.push({ updateOne: { filter: { _id: job._id }, upsert: true,
          update: { $setOnInsert: { ...job, state: "pending", next: job.due, attempts: 0 } } } });
      }
      if (writes.length) await jobs.bulkWrite(writes, { ordered: false });
    }
    for (const ownerId of pending.values()) {
      if (!await db.users.findOne({ _id: ownerId, "reminders.enabled": true }))
        await jobs.updateMany({ ownerId, state: "pending", ...unlocked(now) }, { $set: { state: "cancelled" } });
    }
  }

  async function deliverOne() {
    const now = clock();
    const lease = randomUUID();
    const job = await jobs.findOneAndUpdate({ state: "pending", next: { $lte: now }, ...unlocked(now) },
      { $set: { lease, leaseUntil: new Date(+now + 120000) } },
      { sort: { next: 1 }, returnDocument: "after" });
    if (!job) return false;
    const filter = { _id: job._id, ownerId: job.ownerId, state: "pending", lease };
    function finish(values) {
      return jobs.updateOne(filter, { $set: values, $unset: { lease: "", leaseUntil: "" } });
    }
    // Re-read the source and preferences even if the scheduler has not run since an edit.
    const user = await db.users.findOne({ _id: job.ownerId }, { projection: userFields });
    const target = (await plan(db, user, now, job.event)).get(job._id);
    if (!target) await finish({ state: "cancelled" });
    else {
      const prefs = preferences(user);
      const allowed = allowedAt(DateTime.fromJSDate(now, { zone: prefs.timeZone }), prefs).toJSDate();
      if (target.due > now || allowed > now) {
        await finish({ next: target.due > allowed ? target.due : allowed, due: target.due });
        return true;
      }
      const attempts = job.attempts + 1;
      const text = target.text;
      if (job.channel === "email") {
        try {
          const result = await mailbox.send({ purpose: "reminder", to: user.email, text, messageId: "<" + job._id + "@shortlane.local>" });
          if (result?.skipped) {
            await finish({ state: "cancelled" });
            return true;
          }
        } catch {
          await finish(attempts >= attemptsLimit ? { state: "failed", attempts, finishedAt: now, text } :
            { attempts, next: new Date(+now + 60000 * 2 ** (attempts - 1)) });
          return true;
        }
      }
      await finish({ state: "sent", attempts, finishedAt: now, text });
      if (job.channel === "inApp" && typeof onDeliver === "function") {
        try {
          await onDeliver({ ownerId: job.ownerId, job, target });
        } catch {
          // Notification delivery failure must not revert the reminder job.
        }
      }
    }
    return true;
  }
  return { schedule, deliverOne };
}
