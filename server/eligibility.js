import { ObjectId } from "mongodb";
import {
  evaluateEligibilityRule,
  extractStudentAcademicData,
  validateEligibilityRule,
  validateVerifiedAcademic,
} from "./eligibilityEngine.js";

function publicVersion(doc) {
  return {
    id: String(doc._id),
    driveId: String(doc.driveId),
    version: doc.version,
    rule: doc.rule,
    note: doc.note || "",
    createdAt: doc.createdAt,
  };
}

export function installEligibility(app, db, { resolveOfficerInstitution, logAudit }) {
  const { users, memberships, campusDrives, eligibilityRuleVersions } = db;

  async function evaluateInstitutionStudents(institutionId, rule) {
    const activeMems = await memberships
      .find({ institutionId, role: "student", status: "active" })
      .sort({ createdAt: 1 })
      .limit(500)
      .toArray();
    const sharedMems = activeMems.filter((m) => m.sharingApproved === true);
    const hiddenCount = activeMems.length - sharedMems.length;
    const userIds = sharedMems.map((m) => m.userId);
    const userDocs = userIds.length
      ? await users
          .find(
            { _id: { $in: userIds } },
            {
              projection: {
                email: 1,
                verifiedRecords: 1,
                "profile.name": 1,
                "profile.branch": 1,
                "profile.graduationYear": 1,
                "profile.cgpa": 1,
                "profile.cgpaScale": 1,
                "profile.backlogCount": 1,
                "profile.qualification": 1,
              },
            },
          )
          .toArray()
      : [];
    const byId = new Map(userDocs.map((u) => [String(u._id), u]));

    const counts = { eligible: 0, ineligible: 0, needs_verification: 0 };
    const students = sharedMems.map((m) => {
      const u = byId.get(String(m.userId));
      const academicData = extractStudentAcademicData(u, m);
      const evaluation = evaluateEligibilityRule(rule, academicData);
      counts[evaluation.status] += 1;
      return {
        membershipId: String(m._id),
        name: u?.profile?.name || "",
        email: u?.email || "",
        ...evaluation,
      };
    });

    return { counts, hiddenCount, students };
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

  // Officer: get current rule, immutable version history, and evaluations for approved students
  app.get("/api/officer/drives/:driveId/eligibility", async (req, res) => {
    const found = await loadDriveForOfficer(req, res);
    if (!found) return;
    const { drive } = found;
    const versions = await eligibilityRuleVersions
      .find({ driveId: drive._id })
      .sort({ version: -1 })
      .limit(50)
      .toArray();
    const activeRule = drive.eligibilityRule || versions[0]?.rule || {
      minCgpa: null,
      cgpaScale: 10,
      maxBacklogs: null,
      branches: [],
      graduationYears: [],
      qualifications: [],
    };
    const evaluated = await evaluateInstitutionStudents(drive.institutionId, activeRule);
    res.json({
      driveId: String(drive._id),
      companyName: drive.companyName,
      role: drive.role,
      activeVersion: drive.eligibilityRuleVersion || versions[0]?.version || 0,
      rule: activeRule,
      versions: versions.map(publicVersion),
      ...evaluated,
    });
  });

  // Officer: preview unsaved draft rule without storing a version
  app.post("/api/officer/drives/:driveId/eligibility/preview", async (req, res) => {
    const found = await loadDriveForOfficer(req, res);
    if (!found) return;
    const { drive } = found;
    const { value: rule, error } = validateEligibilityRule(req.body?.rule ?? req.body);
    if (error) return res.status(400).json({ error });
    const evaluated = await evaluateInstitutionStudents(drive.institutionId, rule);
    let sampleResult = null;
    if (req.body?.sampleStudent && typeof req.body.sampleStudent === "object") {
      const sample = req.body.sampleStudent;
      sampleResult = evaluateEligibilityRule(rule, {
        verified: sample.verified || {},
        selfReported: sample.selfReported || {},
      });
    }
    res.json({ rule, preview: true, ...evaluated, sampleResult });
  });

  // Officer: save a new immutable version of the eligibility rule
  app.put("/api/officer/drives/:driveId/eligibility", async (req, res) => {
    const found = await loadDriveForOfficer(req, res);
    if (!found) return;
    const { drive } = found;
    const { value: rule, error } = validateEligibilityRule(req.body?.rule ?? req.body);
    if (error) return res.status(400).json({ error });
    const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 300) : "";

    const latest = await eligibilityRuleVersions
      .find({ driveId: drive._id })
      .sort({ version: -1 })
      .limit(1)
      .toArray();
    const nextVersion = (latest[0]?.version ?? drive.eligibilityRuleVersion ?? 0) + 1;
    const now = new Date();
    const versionDoc = {
      _id: new ObjectId(),
      institutionId: drive.institutionId,
      driveId: drive._id,
      version: nextVersion,
      rule,
      note,
      createdBy: req.ownerId,
      createdAt: now,
    };
    try {
      await eligibilityRuleVersions.insertOne(versionDoc);
    } catch (err) {
      if (err.code === 11000) {
        return res.status(409).json({ error: "Eligibility rule changed concurrently. Reload and try again." });
      }
      throw err;
    }
    await campusDrives.updateOne(
      { _id: drive._id },
      { $set: { eligibilityRule: rule, eligibilityRuleVersion: nextVersion, updatedAt: now } },
    );
    await logAudit(req, "officer", "drive.eligibility_updated", "drive", drive._id, drive.institutionId, {
      version: nextVersion,
      note,
    });
    res.json({
      driveId: String(drive._id),
      version: nextVersion,
      rule,
      note,
      createdAt: now,
    });
  });

  // Officer: record verified academic snapshot for a student membership in their institution
  app.put("/api/officer/memberships/:membershipId/verified-academic", async (req, res) => {
    const id = req.params.membershipId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid membership ID." });
    const existing = await memberships.findOne({ _id: new ObjectId(id) });
    if (!existing) return res.status(404).json({ error: "Membership not found." });
    const resolved = await resolveOfficerInstitution(req, existing.institutionId ? String(existing.institutionId) : "invalid");
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    if (existing.role !== "student" || existing.status !== "active") {
      return res.status(400).json({ error: "Verified academic records can only be updated for active student memberships." });
    }
    const { value, error } = validateVerifiedAcademic(req.body);
    if (error) return res.status(400).json({ error });
    const now = new Date();
    const verifiedAcademic = { ...value, verifiedBy: req.ownerId, verifiedAt: now };
    await memberships.updateOne(
      { _id: existing._id, institutionId: existing.institutionId, role: "student" },
      { $set: { verifiedAcademic, updatedAt: now } },
    );
    await logAudit(req, "officer", "student.academic_verified", "membership", existing._id, existing.institutionId, {
      hasCgpa: value.cgpa !== null,
      cgpaScale: value.cgpaScale,
      branch: value.branch,
      graduationYear: value.graduationYear,
      qualification: value.qualification,
    });
    res.json({
      membershipId: String(existing._id),
      verifiedAcademic: {
        cgpa: verifiedAcademic.cgpa,
        cgpaScale: verifiedAcademic.cgpaScale,
        backlogCount: verifiedAcademic.backlogCount,
        branch: verifiedAcademic.branch,
        graduationYear: verifiedAcademic.graduationYear,
        qualification: verifiedAcademic.qualification,
        verifiedAt: verifiedAcademic.verifiedAt,
      },
    });
  });

  // Student: explanation panel for an open drive belonging to student's active institution
  app.get("/api/campus/drives/:driveId/eligibility", async (req, res) => {
    const id = req.params.driveId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid drive ID." });
    const drive = await campusDrives.findOne({ _id: new ObjectId(id), status: "open" });
    if (!drive) return res.status(404).json({ error: "Open campus drive not found." });
    const mem = await memberships.findOne({
      userId: req.ownerId,
      institutionId: drive.institutionId,
      role: "student",
      status: "active",
    });
    if (!mem) {
      return res.status(403).json({ error: "Active student membership in this institution is required." });
    }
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
    res.json({
      driveId: String(drive._id),
      companyName: drive.companyName,
      role: drive.role,
      ruleVersion: drive.eligibilityRuleVersion || 0,
      rule,
      ...evaluation,
    });
  });
}
