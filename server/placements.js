import { campusRound } from "./tracking.js";
import ExcelJS from "exceljs";
import { ObjectId } from "mongodb";
import { safeCacheCaptureVersion, safeCacheGet, safeCacheInvalidate, safeCacheSet } from "./cache.js";

export const SHORTLIST_STATUSES = ["applied", "shortlisted", "in_progress", "selected", "rejected", "waitlisted"];
export const ATTENDANCE_STATUSES = ["scheduled", "present", "absent"];
export const RESULT_OUTCOMES = ["selected", "rejected", "waitlisted", "on_hold"];

const safeCell = (value) => (typeof value === "string" ? value.replace(/[\x00-\x1f]/g, " ") : value ?? "");

function safeMeetingUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const url = new URL(raw.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "";
    return url.href;
  } catch {
    return "";
  }
}

function parseSlot(rawStart, rawEnd) {
  const start = new Date(rawStart);
  const end = new Date(rawEnd);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return { error: "Provide valid start and end timestamps." };
  }
  if (end <= start) return { error: "End time must be after start time." };
  return { start, end };
}

function publicSchedule(doc) {
  return {
    id: String(doc._id),
    driveId: String(doc.driveId),
    driveApplicationId: String(doc.driveApplicationId),
    round: doc.round,
    start: doc.start,
    end: doc.end,
    location: doc.location || "",
    meetingLink: doc.meetingLink || "",
    attendance: doc.attendance || "scheduled",
    updatedAt: doc.updatedAt,
  };
}

function publicResult(doc, { includeDraftMeta = false } = {}) {
  const out = {
    id: String(doc._id),
    driveId: String(doc.driveId),
    driveApplicationId: String(doc.driveApplicationId),
    outcome: doc.outcome,
    packageInr: doc.packageInr ?? null,
    round: doc.round || "",
    note: doc.note || "",
    published: Boolean(doc.published),
    publishedAt: doc.publishedAt || null,
    correctionCount: Array.isArray(doc.correctionHistory) ? doc.correctionHistory.length : 0,
    updatedAt: doc.updatedAt,
  };
  if (includeDraftMeta) {
    out.correctionHistory = (doc.correctionHistory || []).map((c) => ({
      previousOutcome: c.previousOutcome,
      outcome: c.outcome,
      reason: c.reason || "",
      correctedAt: c.correctedAt,
    }));
    out.hasUnpublishedCorrection = Boolean(
      doc.published && doc.lastCorrectedAt && doc.publishedAt && new Date(doc.lastCorrectedAt) > new Date(doc.publishedAt),
    );
  }
  return out;
}

export function installPlacements(app, db, { resolveOfficerInstitution, logAudit, getNotifications }) {
  const { users, campusDrives, driveApplications, driveSchedules, driveResults, applications } = db;

  async function notifyStudent(ownerId, payload) {
    const notifier = getNotifications?.();
    if (!notifier) return;
    try {
      await notifier.notify({
        ownerId,
        category: payload.category || "interviews",
        title: payload.title,
        body: payload.body,
        lockScreenText: payload.lockScreenText || "A campus placement update is available in Hirevia AI.",
        link: payload.category === "interviews" ? "/#view=interviews" : "/#view=campus",
        dedupeKey: payload.dedupeKey,
      });
    } catch {
      // Notification failure must never block core placement actions.
    }
  }

  async function syncTrackerEvent(driveApp, eventObj) {
    if (!driveApp?.trackerApplicationId) return;
    // Only publish a refresh signal to the registered student's private room.
    await applications.updateOne(
      { _id: driveApp.trackerApplicationId, ownerId: driveApp.studentId },
      {
        $push: { history: eventObj },
        $set: { updatedAt: new Date() },
      },
    );
    getNotifications?.()?.emit?.(driveApp.studentId,"tracker:changed",{module:"campus"});
  }

  async function loadDriveForOfficer(req, res) {
    const id = req.params.driveId;
    if (!ObjectId.isValid(id)) {
      res.status(400).json({ error: "Invalid drive ID." });
      return null;
    }
    const drive = await campusDrives.findOne({ _id: new ObjectId(id) });
    if (!drive) {
      res.status(404).json({ error: "Drive not found." });
      return null;
    }
    const resolved = await resolveOfficerInstitution(req, String(drive.institutionId));
    if (resolved.error) {
      res.status(resolved.status).json({ error: resolved.error });
      return null;
    }
    return { drive, institution: resolved.institution };
  }

  // ---- 1. Filtered shortlist & round progression ----
  app.get("/api/officer/drives/:driveId/shortlist", async (req, res) => {
    const found = await loadDriveForOfficer(req, res);
    if (!found) return;
    const { drive } = found;

    const statusFilter = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const roundFilter = typeof req.query.round === "string" ? req.query.round.trim().toLowerCase() : "";
    const branchFilter = typeof req.query.branch === "string" ? req.query.branch.trim().toLowerCase() : "";
    const search = typeof req.query.search === "string" ? req.query.search.trim().toLowerCase() : "";
    const minCgpa = req.query.minCgpa !== undefined && req.query.minCgpa !== "" ? Number(req.query.minCgpa) : null;
    const includeWithdrawn = req.query.includeWithdrawn === "true";

    const filter = { driveId: drive._id, institutionId: drive.institutionId };
    if (!includeWithdrawn) filter.status = "submitted";

    const rows = await driveApplications.find(filter).sort({ submittedAt: -1 }).limit(500).toArray();
    const appIds = rows.map((r) => r._id);
    const studentIds = [...new Set(rows.map((r) => String(r.studentId)))].map((s) => new ObjectId(s));

    const [userDocs, schedDocs, resultDocs] = await Promise.all([
      studentIds.length ? users.find({ _id: { $in: studentIds } }, { projection: { email: 1, "profile.name": 1 } }).toArray() : [],
      appIds.length ? driveSchedules.find({ driveApplicationId: { $in: appIds } }).sort({ start: 1 }).toArray() : [],
      appIds.length ? driveResults.find({ driveApplicationId: { $in: appIds } }).toArray() : [],
    ]);
    const userMap = new Map(userDocs.map((u) => [String(u._id), u]));
    const schedMap = new Map();
    for (const s of schedDocs) {
      const k = String(s.driveApplicationId);
      if (!schedMap.has(k)) schedMap.set(k, []);
      schedMap.get(k).push(publicSchedule(s));
    }
    const resultMap = new Map(resultDocs.map((r) => [String(r.driveApplicationId), publicResult(r, { includeDraftMeta: true })]));

    let items = rows.map((r) => {
      const u = userMap.get(String(r.studentId));
      const verified = r.decisionSnapshot?.verified || {};
      const selfRep = r.decisionSnapshot?.selfReported || {};
      const branch = verified.branch || selfRep.branch || "";
      const cgpa = verified.cgpa ?? selfRep.cgpa ?? null;
      const cgpaScale = verified.cgpaScale ?? selfRep.cgpaScale ?? null;
      return {
        id: String(r._id),
        driveId: String(r.driveId),
        studentEmail: u?.email || "",
        studentName: u?.profile?.name || "",
        applicationStatus: r.status,
        shortlistStatus: r.shortlistStatus || "applied",
        currentRound: r.currentRound || "Applied",
        branch,
        cgpa,
        cgpaScale,
        resumeLabel: r.resumeLabel || "Resume",
        resumeVersion: r.resumeVersion ?? 1,
        canDownloadResume: r.status === "submitted" && Boolean(r.consentToShareResume),
        schedules: schedMap.get(String(r._id)) || [],
        result: resultMap.get(String(r._id)) || null,
        submittedAt: r.submittedAt,
      };
    });

    if (statusFilter && SHORTLIST_STATUSES.includes(statusFilter)) {
      items = items.filter((i) => i.shortlistStatus === statusFilter);
    }
    if (roundFilter) {
      items = items.filter((i) => i.currentRound.toLowerCase().includes(roundFilter));
    }
    if (branchFilter) {
      items = items.filter((i) => i.branch.toLowerCase() === branchFilter);
    }
    if (minCgpa !== null && Number.isFinite(minCgpa)) {
      items = items.filter((i) => i.cgpa !== null && i.cgpaScale === 10 && i.cgpa >= minCgpa);
    }
    if (search) {
      items = items.filter((i) => i.studentEmail.toLowerCase().includes(search) || i.studentName.toLowerCase().includes(search));
    }

    res.json({
      driveId: String(drive._id),
      companyName: drive.companyName,
      role: drive.role,
      rounds: drive.rounds || [],
      total: items.length,
      items,
    });
  });

  app.post("/api/officer/drives/:driveId/progress", async (req, res) => {
    const found = await loadDriveForOfficer(req, res);
    if (!found) return;
    const { drive } = found;
    const { driveApplicationIds, status, round = "", note = "" } = req.body || {};
    if (!Array.isArray(driveApplicationIds) || !driveApplicationIds.length || driveApplicationIds.length > 200) {
      return res.status(400).json({ error: "Select 1 to 200 drive applications." });
    }
    if (!SHORTLIST_STATUSES.includes(status)) {
      return res.status(400).json({ error: "Choose a valid shortlist status." });
    }
    const cleanRound = typeof round === "string" ? round.trim().slice(0, 100) : "";
    const cleanNote = typeof note === "string" ? note.trim().slice(0, 300) : "";

    const updated = [];
    const failed = [];
    const now = new Date();

    for (const rawId of driveApplicationIds) {
      if (typeof rawId !== "string" || !ObjectId.isValid(rawId)) {
        failed.push({ id: String(rawId), error: "Invalid application ID." });
        continue;
      }
      const appDoc = await driveApplications.findOne({ _id: new ObjectId(rawId) });
      if (!appDoc || !appDoc.driveId.equals(drive._id) || !appDoc.institutionId.equals(drive.institutionId)) {
        failed.push({ id: rawId, error: "Application not found in this drive." });
        continue;
      }
      if (appDoc.status !== "submitted") {
        failed.push({ id: rawId, error: "Cannot progress a withdrawn application." });
        continue;
      }
      const nextRound = cleanRound || appDoc.currentRound || "Shortlisted";
      const prevStatus = appDoc.shortlistStatus || "applied";
      const historyEntry = { round: nextRound, status, note: cleanNote, actorId: req.ownerId, at: now };

      if (prevStatus === status && appDoc.currentRound === nextRound && appDoc.roundHistory?.at(-1)?.note === cleanNote) {
        updated.push({id:rawId,status,round:nextRound});
        continue;
      }
      const write = await driveApplications.updateOne(
        { _id: appDoc._id, status: "submitted", updatedAt: appDoc.updatedAt ?? null },
        {
          $set: { shortlistStatus: status, currentRound: nextRound, updatedAt: now },
          $push: { roundHistory: historyEntry },
        },
      );
      if (!write.matchedCount) {
        failed.push({id:rawId,error:"Registration changed. Refresh before progressing."});
        continue;
      }
      await syncTrackerEvent(appDoc, {
        type: "campusUpdate",
        from: prevStatus,
        to: status,
        round: nextRound,
        note: cleanNote,
        at: now,
        actorId: req.ownerId,
        campusDriveId: drive._id,
      });
      await notifyStudent(appDoc.studentId, {
        category: "applicationUpdates",
        title: `${drive.companyName} — ${nextRound}`,
        body: `Your campus drive status for ${drive.role} at ${drive.companyName} updated to ${status}.`,
        dedupeKey: `campus-progress:${appDoc._id}:${status}:${nextRound}:${now.getTime()}`,
      });
      updated.push({ id: rawId, status, round: nextRound });
    }

    await logAudit(req, "officer", "drive.shortlist_progressed", "drive", drive._id, drive.institutionId, {
      status,
      round: cleanRound,
      updatedCount: updated.length,
      failedCount: failed.length,
    });
    await safeCacheInvalidate(app.locals.cache, `inst:${String(drive.institutionId)}:`);
    res.json({ updated, failed });
  });

  // ---- 2. Bulk scheduling with conflict previews & attendance ----
  async function analyzeScheduleBatch(drive, body) {
    const round = typeof body?.round === "string" ? body.round.trim().slice(0, 100) : "";
    if (!round) return { error: "Enter a round name." };
    const defaultLocation = typeof body?.location === "string" ? body.location.trim().slice(0, 200) : "";
    const defaultLink = body?.meetingLink ? safeMeetingUrl(body.meetingLink) : "";
    if (body?.meetingLink && !defaultLink) {
      return { error: "Use a valid HTTP/HTTPS meeting link without credentials." };
    }
    const items = Array.isArray(body?.items) ? body.items : [];
    if (!items.length || items.length > 200) {
      return { error: "Provide 1 to 200 schedule items." };
    }

    const valid = [];
    const conflicts = [];
    const invalid = [];
    const batchSlotsByStudent = new Map();

    for (const item of items) {
      const rawId = item?.driveApplicationId;
      if (typeof rawId !== "string" || !ObjectId.isValid(rawId)) {
        invalid.push({ driveApplicationId: String(rawId), error: "Invalid application ID." });
        continue;
      }
      const slot = parseSlot(item.start ?? body.start, item.end ?? body.end);
      if (slot.error) {
        invalid.push({ driveApplicationId: rawId, error: slot.error });
        continue;
      }
      const appDoc = await driveApplications.findOne({ _id: new ObjectId(rawId) });
      if (!appDoc || !appDoc.driveId.equals(drive._id) || !appDoc.institutionId.equals(drive.institutionId)) {
        invalid.push({ driveApplicationId: rawId, error: "Application not found in this drive." });
        continue;
      }
      if (appDoc.status !== "submitted") {
        invalid.push({ driveApplicationId: rawId, error: "Student withdrew this application." });
        continue;
      }

      const duplicateRound = await driveSchedules.findOne({ driveApplicationId: appDoc._id, round });
      if (duplicateRound) {
        conflicts.push({
          driveApplicationId: rawId,
          reason: `Already scheduled for round "${round}".`,
          conflictWith: publicSchedule(duplicateRound),
        });
        continue;
      }

      const existingOverlap = await driveSchedules.findOne({
        institutionId: drive.institutionId,
        studentId: appDoc.studentId,
        start: { $lt: slot.end },
        end: { $gt: slot.start },
      });
      if (existingOverlap) {
        conflicts.push({
          driveApplicationId: rawId,
          reason: `Clashes with existing campus schedule (${existingOverlap.round}).`,
          conflictWith: publicSchedule(existingOverlap),
        });
        continue;
      }

      const stuKey = String(appDoc.studentId);
      const batchSlots = batchSlotsByStudent.get(stuKey) || [];
      const batchClash = batchSlots.find((s) => s.start < slot.end && s.end > slot.start);
      if (batchClash) {
        conflicts.push({
          driveApplicationId: rawId,
          reason: "Clashes with another slot in the same batch.",
        });
        continue;
      }
      batchSlots.push(slot);
      batchSlotsByStudent.set(stuKey, batchSlots);

      valid.push({
        driveApplicationId: rawId,
        appDoc,
        round,
        start: slot.start,
        end: slot.end,
        location: typeof item.location === "string" ? item.location.trim().slice(0, 200) : defaultLocation,
        meetingLink: item.meetingLink ? (safeMeetingUrl(item.meetingLink) || "") : defaultLink,
      });
    }

    return { round, valid, conflicts, invalid };
  }

  app.post("/api/officer/drives/:driveId/schedules/preview", async (req, res) => {
    const found = await loadDriveForOfficer(req, res);
    if (!found) return;
    const analysis = await analyzeScheduleBatch(found.drive, req.body);
    if (analysis.error) return res.status(400).json({ error: analysis.error });
    res.json({
      preview: true,
      validCount: analysis.valid.length,
      conflictCount: analysis.conflicts.length,
      invalidCount: analysis.invalid.length,
      valid: analysis.valid.map((v) => ({
        driveApplicationId: v.driveApplicationId,
        round: v.round,
        start: v.start,
        end: v.end,
        location: v.location,
      })),
      conflicts: analysis.conflicts,
      invalid: analysis.invalid,
    });
  });

  app.post("/api/officer/drives/:driveId/schedules/bulk", async (req, res) => {
    const found = await loadDriveForOfficer(req, res);
    if (!found) return;
    const { drive } = found;
    const analysis = await analyzeScheduleBatch(drive, req.body);
    if (analysis.error) return res.status(400).json({ error: analysis.error });

    const created = [];
    const failed = [
      ...analysis.invalid.map((x) => ({ driveApplicationId: x.driveApplicationId, error: x.error, kind: "invalid" })),
      ...analysis.conflicts.map((x) => ({ driveApplicationId: x.driveApplicationId, error: x.reason, kind: "conflict" })),
    ];
    const now = new Date();

    for (const v of analysis.valid) {
      const record = {
        _id: new ObjectId(),
        institutionId: drive.institutionId,
        driveId: drive._id,
        driveApplicationId: v.appDoc._id,
        studentId: v.appDoc.studentId,
        round: v.round,
        start: v.start,
        end: v.end,
        location: v.location,
        meetingLink: v.meetingLink,
        attendance: "scheduled",
        createdBy: req.ownerId,
        createdAt: now,
        updatedAt: now,
      };
      try {
        await driveSchedules.insertOne(record);
      } catch (err) {
        if (err.code === 11000) {
          failed.push({ driveApplicationId: v.driveApplicationId, error: "Duplicate schedule for this round.", kind: "conflict" });
          continue;
        }
        throw err;
      }
      await campusRound(app, db, v.appDoc, record);
      await syncTrackerEvent(v.appDoc, {
        type: "campusSchedule",
        round: v.round,
        start: v.start,
        end: v.end,
        at: now,
        actorId: req.ownerId,
        campusDriveId: drive._id,
      });
      await notifyStudent(v.appDoc.studentId, {
        category: "interviews",
        title: `Interview scheduled: ${drive.companyName} (${v.round})`,
        body: `Your ${v.round} round for ${drive.role} at ${drive.companyName} is scheduled for ${v.start.toISOString()}.`,
        lockScreenText: "A campus interview slot has been scheduled in Hirevia AI.",
        dedupeKey: `campus-schedule:${v.appDoc._id}:${v.round}`,
      });
      created.push(publicSchedule(record));
    }

    await logAudit(req, "officer", "drive.schedules_bulk_created", "drive", drive._id, drive.institutionId, {
      round: analysis.round,
      createdCount: created.length,
      failedCount: failed.length,
    });
    res.status(created.length ? 201 : 409).json({ created, failed });
  });

  app.patch("/api/officer/schedules/:scheduleId/attendance", async (req, res) => {
    const id = req.params.scheduleId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid schedule ID." });
    const attendance = req.body?.attendance;
    if (!ATTENDANCE_STATUSES.includes(attendance)) {
      return res.status(400).json({ error: "Choose scheduled, present, or absent." });
    }
    const existing = await driveSchedules.findOne({ _id: new ObjectId(id) });
    if (!existing) return res.status(404).json({ error: "Schedule not found." });
    const resolved = await resolveOfficerInstitution(req, String(existing.institutionId));
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    const updated = await driveSchedules.findOneAndUpdate(
      { _id: existing._id },
      { $set: { attendance, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    const registration = await driveApplications.findOne({ _id: updated.driveApplicationId, studentId: updated.studentId });
    if (registration?.status === "submitted") await campusRound(app, db, registration, updated);
    getNotifications?.()?.emit?.(updated.studentId,"tracker:changed",{module:"campus"});
    await logAudit(req, "officer", "schedule.attendance_updated", "schedule", updated._id, existing.institutionId, {
      attendance,
    });
    res.json(publicSchedule(updated));
  });

  // ---- 3. Individually published results & corrections ----
  app.put("/api/officer/drive-applications/:appId/result", async (req, res) => {
    const id = req.params.appId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid drive application ID." });
    const appDoc = await driveApplications.findOne({ _id: new ObjectId(id) });
    if (!appDoc) return res.status(404).json({ error: "Drive application not found." });
    const resolved = await resolveOfficerInstitution(req, String(appDoc.institutionId));
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });

    const { outcome, packageInr, round = "", note = "", correctionReason = "" } = req.body || {};
    if (!RESULT_OUTCOMES.includes(outcome)) {
      return res.status(400).json({ error: "Choose selected, rejected, waitlisted, or on_hold." });
    }
    let cleanPkg = null;
    if (packageInr !== null && packageInr !== undefined && packageInr !== "") {
      const n = Number(packageInr);
      if (!Number.isFinite(n) || n < 0 || n > 100000000) return res.status(400).json({ error: "Enter a valid CTC in INR." });
      cleanPkg = Math.round(n);
    }
    const cleanRound = typeof round === "string" ? round.trim().slice(0, 100) : "";
    const cleanNote = typeof note === "string" ? note.trim().slice(0, 500) : "";
    const cleanReason = typeof correctionReason === "string" ? correctionReason.trim().slice(0, 300) : "";

    const existing = await driveResults.findOne({ driveApplicationId: appDoc._id });
    const now = new Date();
    let doc;
    if (!existing) {
      doc = {
        _id: new ObjectId(),
        institutionId: appDoc.institutionId,
        driveId: appDoc.driveId,
        driveApplicationId: appDoc._id,
        studentId: appDoc.studentId,
        outcome,
        packageInr: cleanPkg,
        round: cleanRound,
        note: cleanNote,
        published: false,
        publishedAt: null,
        lastCorrectedAt: null,
        correctionHistory: [],
        createdBy: req.ownerId,
        createdAt: now,
        updatedAt: now,
      };
      await driveResults.insertOne(doc);
    } else {
      const changed = existing.outcome !== outcome || existing.note !== cleanNote || existing.packageInr !== cleanPkg;
      const update = {
        $set: {
          outcome,
          packageInr: cleanPkg,
          round: cleanRound,
          note: cleanNote,
          updatedAt: now,
          ...(changed ? { lastCorrectedAt: now } : {}),
        },
      };
      if (changed) {
        update.$push = {
          correctionHistory: {
            previousOutcome: existing.outcome,
            outcome,
            previousNote: existing.note || "",
            note: cleanNote,
            reason: cleanReason,
            correctedBy: req.ownerId,
            correctedAt: now,
          },
        };
      }
      doc = await driveResults.findOneAndUpdate(
        { _id: existing._id },
        update,
        { returnDocument: "after" },
      );
    }

    await logAudit(req, "officer", existing ? "drive.result_corrected" : "drive.result_recorded", "result", doc._id, appDoc.institutionId, {
      outcome,
      published: doc.published,
    });
    res.json(publicResult(doc, { includeDraftMeta: true }));
  });

  app.post("/api/officer/drive-applications/:appId/result/publish", async (req, res) => {
    const id = req.params.appId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid drive application ID." });
    const appDoc = await driveApplications.findOne({ _id: new ObjectId(id) });
    if (!appDoc) return res.status(404).json({ error: "Drive application not found." });
    const resolved = await resolveOfficerInstitution(req, String(appDoc.institutionId));
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });

    const existing = await driveResults.findOne({ driveApplicationId: appDoc._id });
    if (!existing) {
      return res.status(404).json({ error: "Record a draft result before publishing." });
    }
    const hasPendingCorrection = Boolean(
      existing.published && existing.lastCorrectedAt && existing.publishedAt &&
      new Date(existing.lastCorrectedAt) > new Date(existing.publishedAt),
    );
    // Repeated publish without new corrections is idempotent (no duplicate notifications/events!).
    if (existing.published && !hasPendingCorrection) {
      return res.json({
        alreadyPublished: true,
        duplicate: true,
        result: publicResult(existing, { includeDraftMeta: true }),
      });
    }

    const now = new Date();
    const updated = await driveResults.findOneAndUpdate(
      { _id: existing._id },
      { $set: { published: true, publishedAt: now, updatedAt: now } },
      { returnDocument: "after" },
    );
    const drive = await campusDrives.findOne({ _id: appDoc.driveId }, { projection: { companyName: 1, role: 1 } });
    const companyName = drive?.companyName || "Campus drive";
    const role = drive?.role || "";
    const versionNum = (updated.correctionHistory || []).length + 1;

    await syncTrackerEvent(appDoc, {
      type: hasPendingCorrection ? "campusResultCorrected" : "campusResult",
      outcome: updated.outcome,
      at: now,
      actorId: req.ownerId,
      campusDriveId: appDoc.driveId,
    });
    await notifyStudent(appDoc.studentId, {
      category: "applicationUpdates",
      title: hasPendingCorrection
        ? `Updated placement result: ${companyName}`
        : `Placement result published: ${companyName}`,
      body: `Your ${role ? role + " " : ""}result for ${companyName} is now available in Campus.`,
      // Keep sensitive outcome details off the lock screen!
      lockScreenText: "A campus placement result has been published in Hirevia AI.",
      dedupeKey: `campus-result:${updated._id}:v${versionNum}`,
    });
    await logAudit(req, "officer", hasPendingCorrection ? "drive.result_correction_published" : "drive.result_published", "result", updated._id, appDoc.institutionId, {
      outcome: updated.outcome,
      version: versionNum,
    });
    await safeCacheInvalidate(app.locals.cache, `inst:${String(appDoc.institutionId)}:`);
    res.json({
      alreadyPublished: false,
      duplicate: false,
      result: publicResult(updated, { includeDraftMeta: true }),
    });
  });

  // ---- Student: published results & schedules (strict owner isolation) ----
  app.get("/api/campus/my-results", async (req, res) => {
    const rows = await driveResults
      .find({ studentId: req.ownerId, published: true })
      .sort({ publishedAt: -1 })
      .limit(100)
      .toArray();
    const driveIds = [...new Set(rows.map((r) => String(r.driveId)))].map((s) => new ObjectId(s));
    const drives = driveIds.length
      ? await campusDrives.find({ _id: { $in: driveIds } }, { projection: { companyName: 1, role: 1 } }).toArray()
      : [];
    const driveMap = new Map(drives.map((d) => [String(d._id), d]));
    res.json({
      items: rows.map((r) => ({
        ...publicResult(r),
        companyName: driveMap.get(String(r.driveId))?.companyName || "",
        role: driveMap.get(String(r.driveId))?.role || "",
      })),
    });
  });

  app.get("/api/campus/results/:resultId", async (req, res) => {
    const id = req.params.resultId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid result ID." });
    // Strict owner + published check: another student's result or unpublished draft returns 404.
    const doc = await driveResults.findOne({ _id: new ObjectId(id), studentId: req.ownerId, published: true });
    if (!doc) return res.status(404).json({ error: "Published result not found." });
    const drive = await campusDrives.findOne({ _id: doc.driveId }, { projection: { companyName: 1, role: 1 } });
    res.json({
      ...publicResult(doc),
      companyName: drive?.companyName || "",
      role: drive?.role || "",
    });
  });

  app.get("/api/campus/my-schedules", async (req, res) => {
    const rows = await driveSchedules
      .find({ studentId: req.ownerId })
      .sort({ start: 1 })
      .limit(100)
      .toArray();
    const driveIds = [...new Set(rows.map((r) => String(r.driveId)))].map((s) => new ObjectId(s));
    const drives = driveIds.length
      ? await campusDrives.find({ _id: { $in: driveIds } }, { projection: { companyName: 1, role: 1 } }).toArray()
      : [];
    const driveMap = new Map(drives.map((d) => [String(d._id), d]));
    res.json({
      items: rows.map((s) => ({
        ...publicSchedule(s),
        companyName: driveMap.get(String(s.driveId))?.companyName || "",
        role: driveMap.get(String(s.driveId))?.role || "",
      })),
    });
  });

  // ---- 4. Scoped placement reports & XLSX export ----
  async function buildPlacementReport(inst, query) {
    const driveFilter = { institutionId: inst._id };
    if (typeof query.driveId === "string" && ObjectId.isValid(query.driveId)) {
      driveFilter._id = new ObjectId(query.driveId);
    }
    const branchFilter = typeof query.branch === "string" ? query.branch.trim().toLowerCase() : "";
    const yearFilter = query.graduationYear !== undefined && query.graduationYear !== "" ? Number(query.graduationYear) : null;

    const drives = await campusDrives.find(driveFilter).sort({ createdAt: -1 }).toArray();
    const driveIds = drives.map((d) => d._id);
    const [apps, publishedSelected] = driveIds.length
      ? await Promise.all([
          driveApplications.find({ institutionId: inst._id, driveId: { $in: driveIds } }).toArray(),
          driveResults.find({ institutionId: inst._id, driveId: { $in: driveIds }, published: true, outcome: "selected" }).toArray(),
        ])
      : [[], []];

    const appById = new Map(apps.map((a) => [String(a._id), a]));
    const studentIds = [...new Set(publishedSelected.map((r) => String(r.studentId)))].map((s) => new ObjectId(s));
    const userDocs = studentIds.length
      ? await users.find({ _id: { $in: studentIds } }, { projection: { email: 1, "profile.name": 1 } }).toArray()
      : [];
    const userMap = new Map(userDocs.map((u) => [String(u._id), u]));

    const matchesScope = (appDoc) => {
      if (!appDoc) return false;
      const v = appDoc.decisionSnapshot?.verified || {};
      const sr = appDoc.decisionSnapshot?.selfReported || {};
      const branch = String(v.branch || sr.branch || "");
      const year = v.graduationYear ?? sr.graduationYear ?? null;
      if (branchFilter && branch.toLowerCase() !== branchFilter) return false;
      if (yearFilter !== null && Number.isInteger(yearFilter) && year !== yearFilter) return false;
      return true;
    };

    const scopedSelected = publishedSelected.filter((r) => matchesScope(appById.get(String(r.driveApplicationId))));
    const offersByStudent = new Map();
    for (const r of scopedSelected) {
      const k = String(r.studentId);
      offersByStudent.set(k, (offersByStudent.get(k) || 0) + 1);
    }
    const uniqueStudentsPlaced = offersByStudent.size;
    const offersIssued = scopedSelected.length;
    const multipleOfferStudents = [...offersByStudent.values()].filter((c) => c >= 2).length;

    const byDrive = drives.map((d) => {
      const dApps = apps.filter((a) => a.driveId.equals(d._id) && matchesScope(a));
      const dSel = scopedSelected.filter((r) => r.driveId.equals(d._id));
      return {
        driveId: String(d._id),
        companyName: d.companyName,
        role: d.role,
        status: d.status,
        applicants: dApps.filter((a) => a.status === "submitted").length,
        shortlisted: dApps.filter((a) => ["shortlisted", "in_progress", "selected"].includes(a.shortlistStatus)).length,
        offersIssued: dSel.length,
        uniqueStudentsPlaced: new Set(dSel.map((r) => String(r.studentId))).size,
      };
    });

    const branchBuckets = new Map();
    for (const r of scopedSelected) {
      const appDoc = appById.get(String(r.driveApplicationId));
      const branch = appDoc?.decisionSnapshot?.verified?.branch || appDoc?.decisionSnapshot?.selfReported?.branch || "Unspecified";
      if (!branchBuckets.has(branch)) branchBuckets.set(branch, { offersIssued: 0, students: new Set() });
      const b = branchBuckets.get(branch);
      b.offersIssued += 1;
      b.students.add(String(r.studentId));
    }
    const byBranch = [...branchBuckets.entries()].map(([branch, b]) => ({
      branch,
      offersIssued: b.offersIssued,
      uniqueStudentsPlaced: b.students.size,
    }));

    const offerRows = scopedSelected.map((r) => {
      const appDoc = appById.get(String(r.driveApplicationId));
      const u = userMap.get(String(r.studentId));
      const drive = drives.find((d) => d._id.equals(r.driveId));
      return {
        studentName: u?.profile?.name || "",
        studentEmail: u?.email || "",
        branch: appDoc?.decisionSnapshot?.verified?.branch || appDoc?.decisionSnapshot?.selfReported?.branch || "",
        companyName: drive?.companyName || "",
        role: drive?.role || "",
        packageInr: r.packageInr ?? drive?.packageInr ?? null,
        publishedAt: r.publishedAt,
      };
    });

    return {
      institution: { id: String(inst._id), name: inst.name },
      summary: { offersIssued, uniqueStudentsPlaced, multipleOfferStudents },
      byDrive,
      byBranch,
      offers: offerRows,
    };
  }

  app.get("/api/officer/placement-report", async (req, res) => {
    const resolved = await resolveOfficerInstitution(req, req.query.institutionId);
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    const { driveId, branch, graduationYear } = req.query;
    if (
      (driveId !== undefined && (typeof driveId !== "string" || (driveId && !ObjectId.isValid(driveId)))) ||
      (branch !== undefined && (typeof branch !== "string" || branch.length > 60)) ||
      (graduationYear !== undefined && (typeof graduationYear !== "string" || (graduationYear && !/^\d{4}$/.test(graduationYear))))
    ) {
      return res.status(400).json({ error: "Invalid placement report filter parameter." });
    }
    const inst = resolved.institution;
    const instPrefix = `inst:${String(inst._id)}:`;
    const key = `${instPrefix}placement-report:${encodeURIComponent(driveId || "")}:${encodeURIComponent((branch || "").trim().toLowerCase())}:${encodeURIComponent(graduationYear || "")}`;
    const versionBeforeRead = safeCacheCaptureVersion(app.locals.cache, instPrefix);
    const cached = await safeCacheGet(app.locals.cache, key);
    if (cached) return res.json(cached);
    const report = await buildPlacementReport(inst, req.query);
    await safeCacheSet(
      app.locals.cache, key, report, 30_000,
      versionBeforeRead !== null ? { prefix: instPrefix, expectedVersion: versionBeforeRead } : null,
    );
    res.json(report);
  });

  app.get("/api/officer/placement-report.xlsx", async (req, res) => {
    const resolved = await resolveOfficerInstitution(req, req.query.institutionId);
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    const report = await buildPlacementReport(resolved.institution, req.query);
    await logAudit(req, "officer", "export.placement_report", "institution", resolved.institution._id, resolved.institution._id, {
      offersIssued: report.summary.offersIssued,
      uniqueStudentsPlaced: report.summary.uniqueStudentsPlaced,
    });

    res.set({
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="placement-report-${resolved.institution.slug}.xlsx"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    });

    const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true });
    const addSheet = (name, headings, rows) => {
      const sheet = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
      const head = sheet.addRow(headings.map(safeCell));
      head.font = { bold: true };
      head.commit();
      for (const r of rows) {
        sheet.addRow(r.map(safeCell)).commit();
      }
      sheet.commit();
    };
    addSheet("Summary", ["Metric", "Value"], [
      ["Institution", report.institution.name],
      ["Offers issued (published)", report.summary.offersIssued],
      ["Unique students placed", report.summary.uniqueStudentsPlaced],
      ["Students with multiple offers", report.summary.multipleOfferStudents],
    ]);
    addSheet("By Drive", ["Company", "Role", "Status", "Applicants", "Shortlisted", "Offers Issued", "Unique Students Placed"],
      report.byDrive.map((d) => [d.companyName, d.role, d.status, d.applicants, d.shortlisted, d.offersIssued, d.uniqueStudentsPlaced]));
    addSheet("By Branch", ["Branch", "Offers Issued", "Unique Students Placed"],
      report.byBranch.map((b) => [b.branch, b.offersIssued, b.uniqueStudentsPlaced]));
    addSheet("Offers", ["Student Name", "Email", "Branch", "Company", "Role", "CTC (INR)", "Published At"],
      report.offers.map((o) => [o.studentName, o.studentEmail, o.branch, o.companyName, o.role, o.packageInr ?? "", o.publishedAt ? new Date(o.publishedAt).toISOString().slice(0, 10) : ""]));
    await book.commit();
  });
}
