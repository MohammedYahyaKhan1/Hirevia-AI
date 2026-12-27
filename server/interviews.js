import { paginate, invalidPage } from "./pagination.js";
import { activity, createOnce } from "./tracking.js";
import { openStatuses } from "../interviewRounds.js";
import { queued } from "./calendarSync.js";
import { ObjectId } from "mongodb";
import { DateTime, IANAZone } from "luxon";

export function instant(value, zone) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null;
  const local = DateTime.fromISO(value, { zone });
  // Reject gaps and folds instead of silently moving a meeting by an hour.
  if (!local.isValid || local.toFormat("yyyy-MM-dd'T'HH:mm") !== value ||
      local.getPossibleOffsets().length !== 1) return null;
  return local.toJSDate();
}

function meetingUrl(value) {
  if (!value) return true;
  if (!/^https:\/\/[^/]/i.test(value) || /[\s\\\x00-\x1f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}

const limits = { location: 300, mode: 40, round: 100, meetingLink: 2048, notes: 2000, outcome: 500 };
const allowed = new Set([...Object.keys(limits), "start", "end", "timeZone", "applicationId", "version", "allowOverlap", "markAttended", "status"]);

function validate(body) {
  if (!body || typeof body !== "object" || Object.keys(body).some(key => !allowed.has(key)) ||
      ("allowOverlap" in body && typeof body.allowOverlap !== "boolean"))
    return { error: "Invalid interview fields." };
  const fields = {};
  for (const [key, limit] of Object.entries(limits)) {
    const value = body[key] ?? "";
    if (typeof value !== "string" || value.trim().length > limit)
      return { error: "Invalid " + key + " (maximum " + limit + " characters)." };
    fields[key] = value.trim();
  }
  if (!fields.round) return { error: "Enter a round name." };
  if (!meetingUrl(fields.meetingLink)) return { error: "Use a valid HTTPS meeting link without credentials." };
  const { timeZone } = body;
  if (typeof timeZone !== "string" || timeZone.length > 100 || !IANAZone.isValidZone(timeZone) ||
      /^[+-]/.test(timeZone)) return { error: "Enter an IANA time zone such as Asia/Kolkata." };
  const start = instant(body.start, timeZone);
  const end = instant(body.end, timeZone);
  if (!start || !end) return { error: "Choose valid, unambiguous local times in this zone." };
  if (end <= start) return { error: "End must be after start." };
  return { fields: { ...fields, start, end, timeZone } };
}

export function installInterviews(app, db) {
  const { interviews, applications } = db;
  const path = "/api/interviews";
  const missing = res => res.status(404).json({ error: "Interview or application unavailable." });
  const stale = res => res.status(409).json({ error: "Interview changed. Close and refresh the calendar." });
  app.get(path, async (req, res) => {
    const ownerId = req.ownerId;
    const timeZone = req.user.profile?.timeZone || null;
    const projection = { company:1, role:1, requisitionId:1 };
    if (req.query.choices === "1") {
      const choices = await applications.find({ownerId},{projection}).sort({company:1,role:1,_id:1}).toArray();
      return res.json({applications:choices,timeZone});
    }
    if (req.query.bootstrap === "1")
      return res.json({timeZone,hasApps:!!await applications.findOne({ownerId},{projection:{_id:1}})});
    const filter = { ownerId, status: { $ne:"Cancelled" } };
    if (req.query.status) {
      if (![...openStatuses,"Completed","Attended","Missed"].includes(req.query.status)) invalidPage("Invalid interview status.");
      filter.status=req.query.status;
    }
    if (req.query.from !== undefined || req.query.to !== undefined) {
      const start=new Date(req.query.from), end=new Date(req.query.to);
      if (!(start < end)) invalidPage("Invalid calendar range.");
      filter.start={$lt:end};
      filter.end={$gt:start};
    }
    const {rows,pagination}=await paginate(interviews,filter,req.query,{sort:{start:1},fields:["round","mode","location"],
      projection:{ownerId:0,sync:0,lease:0,leaseUntil:0,externalEventId:0,sourceKey:0}});
    const scope = Object.keys(req.query).length ? {ownerId,_id:{$in:rows.map(row=>row.applicationId)}} : {ownerId};
    const choices = await applications.find(scope,{projection}).sort({company:1,role:1,_id:1}).toArray();
    const ids = new Set(choices.map(a=>String(a._id)));
    res.json({applications:choices,items:rows.filter(i=>ids.has(String(i.applicationId))),pagination,timeZone});
  });

  async function write(req, res) {
    const { ownerId, body } = req;
    const id = req.params.interviewId;
    const invalid = error => res.status(400).json({ error });
    let current, key;
    if (id) {
      if (!ObjectId.isValid(id)) return missing(res);
      key = { ownerId, _id: new ObjectId(id), status: { $ne: "Cancelled" } };
      current = await interviews.findOne(key);
      if (!current) return missing(res);
      if (current.campusScheduleId) return invalid("Managed by your placement office.");
      if (body?.version !== current.version) return stale(res);
      key.version = current.version;
    }
    const applicationId = current?.applicationId ??
      (typeof body?.applicationId === "string" && ObjectId.isValid(body.applicationId) && new ObjectId(body.applicationId));
    const appDoc = applicationId && (body.applicationId === undefined || body.applicationId === String(applicationId))
      ? await applications.findOne({ ownerId, _id: applicationId }, { projection: { _id: 1, company: 1, role: 1 } })
      : null;
    if (!appDoc) return missing(res);

    let changes;
    if (req.method === "PATCH") {
      if (!openStatuses.includes(current.status) || !["Cancelled", "Attended", "Completed", "Missed"].includes(body.status) ||
          Object.keys(body).some(k => !["status", "version"].includes(k)))
        return invalid("Choose a valid action for a scheduled interview.");
      changes = { status: body.status };
    } else {
      const { fields, error } = validate(body);
      if (error) return invalid(error);
      if (current && !openStatuses.includes(current.status) && (+fields.start !== +current.start ||
          +fields.end !== +current.end || fields.timeZone !== current.timeZone))
        return invalid("A finished interview cannot be rescheduled.");
      const moved = !current || +fields.start !== +current.start || +fields.end !== +current.end;
      if (!current) {
        const existing = await interviews.findOne({ ownerId, applicationId, round: fields.round,
          start: fields.start, status: { $ne: "Cancelled" } },
          { projection: { ownerId: 0, sync: 0, lease: 0, leaseUntil: 0, externalEventId: 0, sourceKey: 0 } });
        if (existing) {
          await activity(app, db, ownerId, applicationId, "round:" + existing._id + ":1", existing.round + " scheduled", "Interview", existing.createdAt);
          return res.json(existing);
        }
      }
      if (moved && !body.allowOverlap) {
        const overlap = await interviews.findOne({ ownerId, status: { $ne: "Cancelled" },
          ...(current && { _id: { $ne: current._id } }),
          start: { $lt: fields.end }, end: { $gt: fields.start } }, { projection: { round: 1 } });
        if (overlap) return res.status(409).json({ code: "OVERLAP",
          error: 'This overlaps with "' + overlap.round + '". Save both interviews?' });
      }
      if (body.status !== undefined) {
        if (!openStatuses.includes(current?.status) || !["Completed", "Missed"].includes(body.status) || body.markAttended !== undefined)
          return invalid("Choose a valid interview outcome.");
        fields.status = body.status;
      } else if (body.markAttended !== undefined) {
        if (body.markAttended !== true || !openStatuses.includes(current?.status))
          return invalid("Choose a scheduled interview to mark attended.");
        fields.status = "Attended";
      } else if (current && moved) fields.status = "Rescheduled";
      changes = fields;
    }
    const updatedAt = new Date();
    if (!current) {
      const item = { ...changes, applicationId, version: 1, status: "Scheduled", createdAt: updatedAt, updatedAt };
      const saved = await createOnce(interviews, { ...item, ownerId, ...queued(req.user.calendar) },
        ["round", applicationId, item.round, item.start]);
      const insertedId = saved._id;
      await activity(app, db, ownerId, applicationId, "round:" + insertedId + ":1", item.round + " scheduled", "Interview", saved.createdAt);
      try {
        await req.app.locals.notifications?.notify({
          ownerId, applicationId,
          category: "interviews",
          title: "Interview scheduled: " + item.round,
          body: appDoc.company + " / " + appDoc.role + " — " + item.round + " scheduled.",
          lockScreenText: "An interview update is waiting in Hirevia AI.",
          link: "/?calendar=1",
          dedupeKey: "interview:" + insertedId + ":1",
        });
      } catch {
        // Non-blocking notification.
      }
      return res.status(201).json({ ...item, _id: insertedId });
    }
    const item = await interviews.findOneAndUpdate(key, {
      ...(["Cancelled", "Rescheduled"].includes(changes.status) && { $unset: { sourceKey: "" } }),
      $set: { ...changes, updatedAt, ...queued(req.user.calendar) }, $inc: { version: 1 } },
      { returnDocument: "after", projection: { ownerId: 0, sync: 0, lease: 0, leaseUntil: 0, externalEventId: 0 } });
    if (!item) return stale(res);
    await activity(app, db, ownerId, applicationId, "round:" + item._id + ":" + item.version,
      item.round + " - " + item.status + (item.outcome ? " - " + item.outcome : ""));
    try {
      const action = changes.status?.toLowerCase() || "updated";
      await req.app.locals.notifications?.notify({
        ownerId, applicationId,
        category: "interviews",
        title: "Interview " + action + ": " + item.round,
        body: appDoc.company + " / " + appDoc.role + " — " + item.round + " " + action + ".",
        lockScreenText: "An interview update is waiting in Hirevia AI.",
        link: "/?calendar=1",
        dedupeKey: "interview:" + item._id + ":" + item.version,
      });
    } catch {
      // Non-blocking notification.
    }
    res.json(item);
  }
  app.post(path, write);
  app.put(path + "/:interviewId", write);
  app.patch(path + "/:interviewId", write);
}
