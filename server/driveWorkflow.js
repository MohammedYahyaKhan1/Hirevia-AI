import { queued } from "./calendarSync.js";
import { activity } from "./tracking.js";
import { announceDrive } from "./inbox.js";
import { submitted } from "./inbox.js";
import { ObjectId } from "mongodb";
import { evaluateEligibilityRule, extractStudentAcademicData } from "./eligibilityEngine.js";
import { safeCacheInvalidate } from "./cache.js";

const TRANSITIONS = {
  publish: { from: ["draft"], to: "open", stamp: "publishedAt" },
  close: { from: ["open"], to: "closed", stamp: "closedAt" },
  reopen: { from: ["closed"], to: "open", stamp: "publishedAt" },
  archive: { from: ["draft", "open", "closed"], to: "archived", stamp: "archivedAt" },
};

function publicStudentDriveApp(doc) {
  return {
    id: String(doc._id),
    driveId: String(doc.driveId),
    institutionId: String(doc.institutionId),
    resumeDocumentId: String(doc.resumeDocumentId),
    resumeLabel: doc.resumeLabel || "Resume",
    resumeVersion: doc.resumeVersion ?? 1,
    consentToShareResume: Boolean(doc.consentToShareResume),
    status: doc.status, shortlistStatus: doc.shortlistStatus || null,
    trackerApplicationId: doc.trackerApplicationId ? String(doc.trackerApplicationId) : null,
    decisionSnapshot: doc.decisionSnapshot || null,
    driveSnapshot: doc.driveSnapshot || null,
    submittedAt: doc.submittedAt,
    withdrawnAt: doc.withdrawnAt || null,
  };
}

function publicOfficerDriveApp(doc, user) {
  // Strictly omit trackerApplicationId and ALL private tracker fields/edits (notes, stage, followUp, history).
  return {
    id: String(doc._id),
    driveId: String(doc.driveId),
    studentEmail: user?.email || "",
    studentName: user?.profile?.name || "",
    status: doc.status,
    resumeLabel: doc.resumeLabel || "Resume",
    resumeVersion: doc.resumeVersion ?? 1,
    consentToShareResume: Boolean(doc.consentToShareResume),
    canDownloadResume: doc.status === "submitted" && Boolean(doc.consentToShareResume),
    decisionSnapshot: doc.decisionSnapshot || null,
    submittedAt: doc.submittedAt,
    withdrawnAt: doc.withdrawnAt || null,
  };
}

function safeDownloadName(name) {
  return String(name || "resume.pdf").replace(/[^\w.\-() ]/g, "_").slice(0, 120) || "resume.pdf";
}

export function installDriveWorkflow(app, db, { resolveOfficerInstitution, logAudit, publicDrive, getStorage }) {
  const { users, memberships, campusDrives, documents, applications, driveApplications } = db;

  // Officer: explicit lifecycle transitions (draft -> open/published -> closed -> archived)
  app.post("/api/officer/drives/:driveId/transition", async (req, res) => {
    const id = req.params.driveId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid drive ID." });
    const action = req.body?.action;
    const spec = TRANSITIONS[action];
    if (!spec) {
      return res.status(400).json({ error: "Choose publish, close, reopen, or archive." });
    }
    const existing = await campusDrives.findOne({ _id: new ObjectId(id) });
    if (!existing) return res.status(404).json({ error: "Drive not found." });
    const resolved = await resolveOfficerInstitution(req, String(existing.institutionId));
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    if (!spec.from.includes(existing.status)) {
      return res.status(409).json({
        error: `Cannot ${action} a drive currently in '${existing.status}' status.`,
      });
    }
    const now = new Date();
    const updateSet = { status: spec.to, [spec.stamp]: now, updatedAt: now };
    if (action === "reopen") updateSet.closedAt = null;
    const updated = await campusDrives.findOneAndUpdate(
      { _id: existing._id, status: existing.status },
      { $set: updateSet },
      { returnDocument: "after" },
    );
    if (!updated) {
      return res.status(409).json({ error: "Drive status changed concurrently. Reload and try again." });
    }
    await logAudit(req, "officer", "drive." + action, "drive", updated._id, existing.institutionId, {
      fromStatus: existing.status,
      toStatus: spec.to,
    });
    await safeCacheInvalidate(app.locals.cache, `inst:${String(existing.institutionId)}:`);
    if (existing.status !== "open") await announceDrive(app,db,updated).catch(()=>{});
    res.json(publicDrive(updated, resolved.institution.name));
  });

  // Officer: list applications for a drive (with frozen decision snapshots, ZERO private tracker edits)
  app.get("/api/officer/drives/:driveId/applications", async (req, res) => {
    const id = req.params.driveId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid drive ID." });
    const drive = await campusDrives.findOne({ _id: new ObjectId(id) });
    if (!drive) return res.status(404).json({ error: "Drive not found." });
    const resolved = await resolveOfficerInstitution(req, String(drive.institutionId));
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });

    const rows = await driveApplications
      .find({ driveId: drive._id, institutionId: drive.institutionId })
      .sort({ submittedAt: -1 })
      .limit(500)
      .toArray();
    const studentIds = [...new Set(rows.map((r) => String(r.studentId)))].map((s) => new ObjectId(s));
    const userDocs = studentIds.length
      ? await users
          .find({ _id: { $in: studentIds } }, { projection: { email: 1, "profile.name": 1 } })
          .toArray()
      : [];
    const byId = new Map(userDocs.map((u) => [String(u._id), u]));

    const counts = {
      total: rows.length,
      submitted: rows.filter((r) => r.status === "submitted").length,
      withdrawn: rows.filter((r) => r.status === "withdrawn").length,
    };
    res.json({
      driveId: String(drive._id),
      companyName: drive.companyName,
      role: drive.role,
      counts,
      items: rows.map((r) => publicOfficerDriveApp(r, byId.get(String(r.studentId)))),
    });
  });

  // Officer: download consented resume for an active (non-withdrawn) drive application
  app.get("/api/officer/drive-applications/:appId/resume", async (req, res) => {
    const id = req.params.appId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid drive application ID." });
    const driveApp = await driveApplications.findOne({ _id: new ObjectId(id) });
    if (!driveApp) return res.status(404).json({ error: "Drive application not found." });
    const resolved = await resolveOfficerInstitution(req, String(driveApp.institutionId));
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    if (driveApp.status !== "submitted" || driveApp.consentToShareResume !== true) {
      return res.status(403).json({ error: "Resume access is revoked because the application was withdrawn or lacks consent." });
    }
    const doc = await documents.findOne({ _id: driveApp.resumeDocumentId, ownerId: driveApp.studentId });
    if (!doc) return res.status(404).json({ error: "Resume document is no longer available." });
    const storage = getStorage?.();
    if (!storage) return res.status(503).json({ error: "Document storage unavailable." });
    let bytes;
    try {
      bytes = await storage.get(doc.storageKey);
    } catch (err) {
      if (err.code === "ENOENT") return res.status(404).json({ error: "Resume file not found in storage." });
      throw err;
    }
    res.set({
      "Content-Type": doc.mimeType || "application/octet-stream",
      "Content-Disposition": `attachment; filename="${safeDownloadName(doc.originalName)}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    });
    res.send(bytes);
  });

  // Student: list own campus drive applications
  app.get("/api/campus/my-applications", async (req, res) => {
    const rows = await driveApplications
      .find({ studentId: req.ownerId })
      .sort({ submittedAt: -1 })
      .limit(100)
      .toArray();
    res.json({ items: rows.map(publicStudentDriveApp) });
  });

  // Student: apply once to an open campus drive with selected resume & explicit consent
  app.post("/api/campus/drives/:driveId/apply", async (req, res) => {
    const id = req.params.driveId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid drive ID." });
    const drive = await campusDrives.findOne({ _id: new ObjectId(id) });
    if (!drive) return res.status(404).json({ error: "Campus drive not found." });

    // 1. Institution membership check (blocks users from other colleges)
    const mem = await memberships.findOne({
      userId: req.ownerId,
      institutionId: drive.institutionId,
      role: "student",
      status: "active",
    });
    if (!mem) {
      return res.status(403).json({ error: "Active student membership in this institution is required to apply." });
    }

    // 2. Drive lifecycle status check
    if (drive.status !== "open") {
      return res.status(409).json({ error: "This campus drive is not accepting applications." });
    }

    // 3. Server-side deadline check
    const now = new Date();
    if (drive.deadline && now.getTime() >= new Date(drive.deadline).getTime()) {
      return res.status(409).json({
        error: "The application deadline for this drive has passed.",
        code: "DEADLINE_PASSED",
      });
    }

    // 4. Consent & resume validation
    const { resumeDocumentId, consentToShareResume } = req.body || {};
    if (consentToShareResume !== true) {
      return res.status(400).json({ error: "You must consent to share your selected resume with the placement office." });
    }
    if (typeof resumeDocumentId !== "string" || !ObjectId.isValid(resumeDocumentId)) {
      return res.status(400).json({ error: "Select a valid resume version from your document library." });
    }
    const resume = await documents.findOne({
      _id: new ObjectId(resumeDocumentId),
      ownerId: req.ownerId,
      type: "resume",
    });
    if (!resume) {
      return res.status(404).json({ error: "Selected resume version not found." });
    }

    // 5. Reject if already applied or withdrawn
    const existingApp = await driveApplications.findOne({ driveId: drive._id, studentId: req.ownerId });
    if (existingApp) {
      return res.status(409).json({
        error: existingApp.status === "withdrawn"
          ? "You withdrew your application for this drive and cannot reapply."
          : "You have already applied to this campus drive.",
        code: existingApp.status === "withdrawn" ? "APPLICATION_WITHDRAWN" : "DUPLICATE_APPLICATION",
      });
    }

    // 6. Server-side eligibility recheck against current rule snapshot
    const rule = drive.eligibilityRule || {
      minCgpa: null,
      cgpaScale: 10,
      maxBacklogs: null,
      branches: [],
      graduationYears: [],
      qualifications: [],
    };
    const academicData = extractStudentAcademicData(req.user, mem);
    const evaluation = evaluateEligibilityRule(rule, academicData);
    if (evaluation.status !== "eligible") {
      return res.status(409).json({
        error: evaluation.status === "needs_verification"
          ? "Your eligibility requires officer verification before applying."
          : "You do not meet the current eligibility criteria for this drive.",
        code: "NOT_ELIGIBLE",
        evaluation,
      });
    }

    // 7. Create linked private tracker entry (private to student; officer never reads it)
    const trackerId = new ObjectId();
    const trackerRecord = {
      _id: trackerId,
      ownerId: req.ownerId,
      company: drive.companyName,
      role: drive.role,
      stage: "Applied",
      source: "Campus drive",
      appliedDate: now.toISOString().slice(0, 10),
      notes: "",
      followUp: null,
      deadline: drive.deadline ? new Date(drive.deadline).toISOString().slice(0, 10) : null,
      resumeDocumentId: resume._id,
      campusDriveId: drive._id,
      version: 1,
      createdAt: now,
      updatedAt: now,
      history: [{
        type: "created",
        from: null,
        to: "Applied",
        at: now,
        actorId: req.ownerId,
        version: 1,
        closedReason: null,
      }],
    };
    await applications.insertOne(trackerRecord);

    // 8. Persist drive application with frozen decision snapshot & unique { driveId, studentId } index
    const driveAppRecord = {
      _id: new ObjectId(),
      driveId: drive._id,
      institutionId: drive.institutionId,
      studentId: req.ownerId,
      membershipId: mem._id,
      resumeDocumentId: resume._id,
      resumeLabel: resume.label || resume.originalName || "Resume",
      resumeVersion: resume.version ?? 1,
      consentToShareResume: true,
      consentedAt: now,
      status: "submitted",
      trackerApplicationId: trackerId,
      decisionSnapshot: {
        evaluatedAt: now,
        ruleVersion: drive.eligibilityRuleVersion || 0,
        rule,
        status: evaluation.status,
        criteria: evaluation.criteria,
        verified: evaluation.dataSummary.verified,
        selfReported: evaluation.dataSummary.selfReported,
      },
      driveSnapshot: {
        companyName: drive.companyName,
        role: drive.role,
        location: drive.location || "", eligibility: drive.eligibility || "",
        packageInr: drive.packageInr ?? null,
        deadline: drive.deadline || null,
        rounds: Array.isArray(drive.rounds) ? drive.rounds : [],
      },
      submittedAt: now,
      withdrawnAt: null,
      updatedAt: now,
    };

    try {
      await driveApplications.insertOne(driveAppRecord);
    } catch (err) {
      // Roll back the private tracker row on duplicate/concurrent submission!
      await applications.deleteOne({ _id: trackerId, ownerId: req.ownerId }).catch(() => {});
      if (err.code === 11000) {
        return res.status(409).json({
          error: "You have already applied to this campus drive.",
          code: "DUPLICATE_APPLICATION",
        });
      }
      throw err;
    }

    await logAudit(req, "student", "drive.application_submitted", "drive", drive._id, drive.institutionId, {
      ruleVersion: drive.eligibilityRuleVersion || 0,
      resumeVersion: resume.version ?? 1,
    });
    await safeCacheInvalidate(app.locals.cache, `inst:${String(drive.institutionId)}:`);
    await safeCacheInvalidate(app.locals.cache, `user:${String(req.ownerId)}:`);
    await db.notifications.updateMany({ownerId:req.ownerId,driveId:String(drive._id)},
      {$set:{applicationId:String(trackerId),readAt:now}});
    await submitted(app,trackerRecord);
    res.status(201).json(publicStudentDriveApp(driveAppRecord));
  });

  // Student: withdraw submitted campus drive application (keeps private tracker entry intact)
  app.post("/api/campus/drives/:driveId/withdraw", async (req, res) => {
    const id = req.params.driveId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid drive ID." });
    const now = new Date();
    const updated = await driveApplications.findOneAndUpdate(
      { driveId: new ObjectId(id), studentId: req.ownerId, status: "submitted" },
      { $set: { status: "withdrawn", withdrawnAt: now, updatedAt: now } },
      { returnDocument: "after" },
    );
    if (!updated) {
      return res.status(404).json({ error: "Active drive application not found or already withdrawn." });
    }
    await db.interviews.updateMany({ownerId:req.ownerId,applicationId:updated.trackerApplicationId,
      campusScheduleId:{$exists:true},status:{$in:["Scheduled","Rescheduled"]}},
      {$set:{status:"Cancelled",updatedAt:now,...queued(req.user.calendar)},$inc:{version:1}});
    await activity(app,db,req.ownerId,updated.trackerApplicationId,"withdraw:"+updated._id,"Campus registration withdrawn");
    await logAudit(req, "student", "drive.application_withdrawn", "drive", updated.driveId, updated.institutionId, {
      driveApplicationId: String(updated._id),
    });
    await safeCacheInvalidate(app.locals.cache, `inst:${String(updated.institutionId)}:`);
    res.json(publicStudentDriveApp(updated));
  });
}
