import { paginate } from "./pagination.js";
import { announceDrive } from "./inbox.js";
import { ObjectId } from "mongodb";
import { normalize } from "./challenges.js";
import { seedSampleCompanies } from "./companies.js";
import { installEligibility } from "./eligibility.js";
import { installDriveWorkflow } from "./driveWorkflow.js";
import { installPlacements } from "./placements.js";
import { safeCacheInvalidate } from "./cache.js";

export const CAMPUS_ROLES = ["student", "officer", "admin"];
export const MEMBERSHIP_STATUSES = ["pending", "active", "revoked"];
export const DRIVE_STATUSES = ["draft", "open", "closed", "archived"];

function slugify(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function safeUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const url = new URL(raw.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "";
    return url.href;
  } catch {
    return "";
  }
}

function parseIsoDate(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string") return undefined;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return undefined;
  return d;
}

function publicInstitution(doc) {
  return {
    id: String(doc._id),
    slug: doc.slug,
    name: doc.name,
    domain: doc.domain || "",
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function publicMembership(doc, userEmail = null) {
  const out = {
    id: String(doc._id),
    userId: String(doc.userId),
    institutionId: doc.institutionId ? String(doc.institutionId) : null,
    institutionName: doc.institutionName || (doc.institutionId ? "Institution" : "Platform"),
    role: doc.role,
    status: doc.status,
    sharingApproved: Boolean(doc.sharingApproved),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
  if (userEmail !== null) out.email = userEmail;
  return out;
}

function publicDrive(doc, institutionName = "") {
  return {
    id: String(doc._id),
    institutionId: String(doc.institutionId),
    institutionName: institutionName || doc.institutionName || "",
    companyName: doc.companyName,
    role: doc.role,
    location: doc.location || "",
    packageInr: doc.packageInr ?? null,
    ctcInr: doc.packageInr ?? null,
    eligibility: doc.eligibility || "",
    eligibilityRuleVersion: doc.eligibilityRuleVersion || 0,
    rounds: Array.isArray(doc.rounds) ? doc.rounds : [],
    description: doc.description || "",
    scheduleAt: doc.scheduleAt || null,
    deadline: doc.deadline || null,
    status: doc.status,
    publishedAt: doc.publishedAt || null,
    closedAt: doc.closedAt || null,
    archivedAt: doc.archivedAt || null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function publicAudit(doc) {
  return {
    id: String(doc._id),
    actorEmail: doc.actorEmail || "",
    actorRole: doc.actorRole || "",
    action: doc.action,
    targetType: doc.targetType || "",
    targetId: doc.targetId || "",
    institutionId: doc.institutionId ? String(doc.institutionId) : null,
    details: doc.details || {},
    createdAt: doc.createdAt,
  };
}

function validateInstitution(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Provide institution details." };
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 120) return { error: "Enter an institution name (1–120 characters)." };
  const slug = slugify(body.slug || name);
  if (!slug) return { error: "Institution name must include letters or numbers." };
  const domain = typeof body.domain === "string" ? body.domain.trim().toLowerCase().slice(0, 120) : "";
  if (domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    return { error: "Enter a valid institution email domain such as college.edu." };
  }
  return { value: { name, slug, domain } };
}

function validateDrive(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Provide campus drive details." };
  }
  const companyName = typeof body.companyName === "string" ? body.companyName.trim() : "";
  const role = typeof body.role === "string" ? body.role.trim() : "";
  const eligibility = typeof body.eligibility === "string" ? body.eligibility.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const status = body.status ?? "draft";
  if (!companyName || companyName.length > 100) return { error: "Enter a company name (1–100 characters)." };
  if (!role || role.length > 100) return { error: "Enter a role title (1–100 characters)." };
  if (eligibility.length > 500) return { error: "Eligibility must be 500 characters or fewer." };
  if (description.length > 1500) return { error: "Description must be 1,500 characters or fewer." };
  if (!DRIVE_STATUSES.includes(status)) return { error: "Status must be draft, open, closed, or archived." };

  const rawPackage = body.packageInr !== undefined ? body.packageInr : body.ctcInr;
  let packageInr = null;
  if (rawPackage !== null && rawPackage !== undefined && rawPackage !== "") {
    const num = Number(rawPackage);
    if (!Number.isFinite(num) || num < 0 || num > 100000000) {
      return { error: "Enter a valid annual CTC in INR." };
    }
    packageInr = Math.round(num);
  }
  const rawRounds = Array.isArray(body.rounds)
    ? body.rounds
    : typeof body.rounds === "string"
      ? body.rounds.split(",")
      : [];
  const rounds = rawRounds
    .map((r) => String(r || "").trim())
    .filter(Boolean)
    .slice(0, 15)
    .map((r) => r.slice(0, 100));
  const scheduleAt = parseIsoDate(body.scheduleAt);
  if (scheduleAt === undefined) return { error: "Enter a valid drive schedule date/time." };
  const deadline = parseIsoDate(body.deadline);
  if (deadline === undefined) return { error: "Enter a valid application deadline date/time." };

  const location = typeof body.location === "string" ? body.location.trim().slice(0, 160) : "";
  return { value: { companyName, role, location, packageInr, rounds, eligibility, description, scheduleAt, deadline, status } };
}

function validateCompany(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Provide company profile details." };
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 80) return { error: "Enter a company name (1–80 characters)." };
  const website = body.website ? safeUrl(body.website) : "";
  if (body.website && !website) return { error: "Use a valid HTTP or HTTPS website URL." };
  const cleanList = (arr, max, len) => {
    const source = Array.isArray(arr) ? arr : typeof arr === "string" ? arr.split(",") : [];
    return source.map((s) => String(s || "").trim()).filter(Boolean).slice(0, max).map((s) => s.slice(0, len));
  };
  const salaryRanges = Array.isArray(body.salaryRanges)
    ? body.salaryRanges
        .filter((r) => r && Number.isFinite(Number(r.min)) && Number.isFinite(Number(r.max)) && Number(r.min) <= Number(r.max))
        .slice(0, 15)
        .map((r) => ({
          role: String(r.role || "").trim().slice(0, 100),
          min: Math.round(Number(r.min)),
          max: Math.round(Number(r.max)),
          currency: "INR",
          sourceDate: /^\d{4}-\d{2}-\d{2}$/.test(String(r.sourceDate || "")) ? String(r.sourceDate) : "",
        }))
    : [];
  const prepResources = Array.isArray(body.prepResources)
    ? body.prepResources
        .map((p) => ({ title: String(p?.title || "").trim().slice(0, 120), url: safeUrl(p?.url || "") }))
        .filter((p) => p.title && p.url)
        .slice(0, 20)
    : [];
  return {
    value: {
      slug: slugify(name),
      name,
      website,
      roles: cleanList(body.roles, 30, 100),
      salaryRanges,
      recruitmentRounds: cleanList(body.recruitmentRounds, 20, 120),
      eligibility: typeof body.eligibility === "string" ? body.eligibility.trim().slice(0, 400) : "",
      prepResources,
      interviewQuestions: cleanList(body.interviewQuestions, 30, 300),
      dataSource: "official",
    },
  };
}

export function installCampus(app, db, { authenticate, getStorage = () => app.locals.documentStorage, getNotifications = () => app.locals.notifications, onMembershipRevoked = null }) {
  const { users, institutions, memberships, campusDrives, campusAuditLogs, companies } = db;

  function categoryForAction(action) {
    const a = String(action || "");
    if (a.startsWith("membership.") || a.startsWith("role.")) return "role";
    if (a.startsWith("drive.eligibility") || a.startsWith("student.academic_verified")) return "eligibility";
    if (a.startsWith("drive.result")) return "result";
    if (a.startsWith("drive.")) return "drive";
    if (a.startsWith("export.")) return "export";
    return "audit";
  }

  async function logAudit(req, actorRole, action, targetType, targetId, institutionId = null, details = {}) {
    await campusAuditLogs.insertOne({
      _id: new ObjectId(),
      actorId: req.ownerId,
      actorEmail: req.user.email,
      actorRole,
      action,
      targetType,
      targetId: String(targetId || ""),
      institutionId: institutionId ? new ObjectId(institutionId) : null,
      details,
      createdAt: new Date(),
    });
    await app.locals.audit?.record({
      req,
      actorId: req.ownerId,
      actorEmail: req.user?.email,
      actorRole,
      institutionId,
      scope: institutionId ? "institution" : "platform",
      category: categoryForAction(action),
      action,
      targetType,
      targetId,
      outcome: "success",
      metadata: details,
    });
  }

  async function getActiveMemberships(userId) {
    return memberships.find({ userId, status: "active" }).toArray();
  }

  function requireVerified(req, res, next) {
    if (req.user?.emailVerified !== true) {
      return res.status(403).json({ error: "Verify your email to continue." });
    }
    next();
  }

  function requireCampusRole(...allowedRoles) {
    return async (req, res, next) => {
      try {
        const active = await getActiveMemberships(req.ownerId);
        const matching = active.filter((m) => allowedRoles.includes(m.role));
        if (!matching.length) {
          await app.locals.audit?.record({
            req,
            actorId: req.ownerId,
            actorEmail: req.user?.email,
            actorRole: req.user?.role || "student",
            scope: "platform",
            category: "role",
            action: "role.access_denied",
            targetType: "route",
            targetId: req.originalUrl?.split("?")[0] || "",
            outcome: "denied",
            metadata: { requiredRoles: allowedRoles },
          });
          return res.status(403).json({ error: "Insufficient campus role permissions." });
        }
        req.activeMemberships = active;
        req.campusRoles = [...new Set(active.map((m) => m.role))];
        next();
      } catch (err) {
        next(err);
      }
    };
  }

  function officerInstitutionIds(req) {
    return (req.activeMemberships || [])
      .filter((m) => m.role === "officer" && m.institutionId)
      .map((m) => m.institutionId);
  }

  async function resolveOfficerInstitution(req, rawId) {
    const allowedIds = officerInstitutionIds(req);
    const allowedSet = new Set(allowedIds.map((id) => String(id)));
    if (rawId) {
      if (!ObjectId.isValid(rawId)) return { error: "Invalid institution ID.", status: 400 };
      if (!allowedSet.has(String(rawId))) {
        return { error: "You do not have officer access to this institution.", status: 403 };
      }
      const inst = await institutions.findOne({ _id: new ObjectId(rawId) });
      if (!inst) return { error: "Institution not found.", status: 404 };
      return { institution: inst };
    }
    if (!allowedIds.length) {
      return { error: "No active institution assignment found.", status: 403 };
    }
    const inst = await institutions.findOne({ _id: allowedIds[0] });
    if (!inst) return { error: "Institution not found.", status: 404 };
    return { institution: inst };
  }

  // ---- Student / shared campus context routes ----
  app.use("/api/campus", authenticate, requireVerified);

  app.get("/api/campus/context", async (req, res) => {
    if (req.query.rolesOnly === "1") {
      const roles = await memberships.distinct("role",{userId:req.ownerId,status:"active"});
      if (req.user.role==="student" && !roles.includes("student")) roles.push("student");
      return res.json({activeRoles:roles});
    }
    const [myMemberships, allInstitutions] = await Promise.all([
      memberships.find({ userId: req.ownerId }).sort({ createdAt: 1 }).toArray(),
      institutions.find({}).sort({ name: 1 }).limit(100).toArray(),
    ]);
    const instMap = new Map(allInstitutions.map((i) => [String(i._id), i]));
    const active = myMemberships.filter((m) => m.status === "active");
    const activeRoles = [...new Set([
      ...(req.user.role === "student" ? ["student"] : []),
      ...active.map((m) => m.role),
    ])];
    const studentInstIds = active
      .filter((m) => m.role === "student" && m.institutionId)
      .map((m) => m.institutionId);
    const {rows:openDrives,pagination} = await paginate(campusDrives,
      {institutionId:{$in:studentInstIds},status:"open"},req.query,
      {sort:{scheduleAt:1,createdAt:-1},fields:["companyName","role","location","deadline"],size:50});

    if (typeof req.query.focus==="string" && ObjectId.isValid(req.query.focus) && !openDrives.some(d=>String(d._id)===req.query.focus)) {
      const focus=await campusDrives.findOne({_id:new ObjectId(req.query.focus),institutionId:{$in:studentInstIds},status:"open"});
      if(focus) openDrives.unshift(focus);
    }
    res.json({
      activeRoles,
      memberships: myMemberships.map((m) => ({
        ...publicMembership(m),
        institutionName: m.institutionId ? (instMap.get(String(m.institutionId))?.name || m.institutionName || "Institution") : "Platform",
      })),
      institutions: allInstitutions.map(publicInstitution),
      pagination, openDrives: openDrives.map((d) =>
        publicDrive(d, instMap.get(String(d.institutionId))?.name || ""),
      ),
    });
  });

  app.post("/api/campus/memberships/request", async (req, res) => {
    const body = req.body || {};
    // Reject any attempt to self-promote or bypass approval.
    if (("role" in body && body.role !== "student") || ("status" in body && body.status !== "pending")) {
      return res.status(400).json({ error: "Self-assignment of officer, admin, or active status is not allowed." });
    }
    if ("approvedBy" in body || "ownerId" in body || "userId" in body) {
      return res.status(400).json({ error: "Invalid membership request fields." });
    }
    const { institutionId } = body;
    if (typeof institutionId !== "string" || !ObjectId.isValid(institutionId)) {
      return res.status(400).json({ error: "Choose a valid institution." });
    }
    const inst = await institutions.findOne({ _id: new ObjectId(institutionId) });
    if (!inst) return res.status(404).json({ error: "Institution not found." });

    const existing = await memberships.findOne({ userId: req.ownerId, institutionId: inst._id });
    if (existing) {
      if (existing.status === "revoked") {
        return res.status(403).json({ error: "Membership for this institution was revoked. Contact your placement office or admin." });
      }
      return res.status(409).json({ error: "You already have a membership or pending request for this institution." });
    }

    const now = new Date();
    const record = {
      _id: new ObjectId(),
      userId: req.ownerId,
      institutionId: inst._id,
      institutionName: inst.name,
      role: "student",
      status: "pending",
      sharingApproved: false,
      approvedBy: null,
      createdAt: now,
      updatedAt: now,
    };
    await memberships.insertOne(record);
    await logAudit(req, "student", "membership.requested", "membership", record._id, inst._id, {
      institutionName: inst.name,
    });
    res.status(201).json(publicMembership(record));
  });

  app.patch("/api/campus/memberships/:id/sharing", async (req, res) => {
    const id = req.params.id;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid membership ID." });
    if (typeof req.body?.sharingApproved !== "boolean") {
      return res.status(400).json({ error: "Specify sharingApproved as true or false." });
    }
    const updated = await memberships.findOneAndUpdate(
      { _id: new ObjectId(id), userId: req.ownerId, role: "student", status: "active" },
      { $set: { sharingApproved: req.body.sharingApproved, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    if (!updated) return res.status(404).json({ error: "Active student membership not found." });
    res.json(publicMembership(updated));
  });

  // ---- Placement Officer routes (strictly institution-scoped) ----
  app.use("/api/officer", authenticate, requireVerified, requireCampusRole("officer"));

  app.get("/api/officer/institutions", async (req, res) => {
    const ids = officerInstitutionIds(req);
    const list = await institutions.find({ _id: { $in: ids } }).sort({ name: 1 }).toArray();
    res.json({ items: list.map(publicInstitution) });
  });

  app.get("/api/officer/overview", async (req, res) => {
    const resolved = await resolveOfficerInstitution(req, req.query.institutionId);
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    const inst = resolved.institution;
    const [draftDrives, openDrives, closedDrives, archivedDrives, approvedStudents, pendingStudents, upcomingDrives] = await Promise.all([
      campusDrives.countDocuments({ institutionId: inst._id, status: "draft" }),
      campusDrives.countDocuments({ institutionId: inst._id, status: "open" }),
      campusDrives.countDocuments({ institutionId: inst._id, status: "closed" }),
      campusDrives.countDocuments({ institutionId: inst._id, status: "archived" }),
      memberships.countDocuments({ institutionId: inst._id, role: "student", status: "active", sharingApproved: true }),
      memberships.countDocuments({ institutionId: inst._id, role: "student", status: "pending" }),
      campusDrives.countDocuments({ institutionId: inst._id, status: { $in: ["draft", "open"] }, scheduleAt: { $gte: new Date() } }),
    ]);
    res.json({
      institution: publicInstitution(inst),
      counts: {
        draftDrives,
        openDrives,
        closedDrives,
        archivedDrives,
        totalDrives: draftDrives + openDrives + closedDrives + archivedDrives,
        approvedStudents,
        pendingStudents,
        upcomingDrives,
      },
    });
  });

  app.get("/api/officer/drives", async (req, res) => {
    const resolved = await resolveOfficerInstitution(req, req.query.institutionId);
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    const inst = resolved.institution;
    const {rows,pagination} = await paginate(campusDrives,{institutionId:inst._id},req.query,
      {sort:{createdAt:-1},fields:["companyName","role","location","deadline"],size:100});
    res.json({
      institution: publicInstitution(inst),
      pagination, items: rows.map((d) => publicDrive(d, inst.name)),
    });
  });

  app.post("/api/officer/drives", async (req, res) => {
    const resolved = await resolveOfficerInstitution(req, req.body?.institutionId);
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    const inst = resolved.institution;
    const { value, error } = validateDrive(req.body);
    if (error) return res.status(400).json({ error });
    const now = new Date();
    const record = {
      _id: new ObjectId(),
      institutionId: inst._id,
      institutionName: inst.name,
      ...value,
      createdBy: req.ownerId,
      createdAt: now,
      updatedAt: now,
    };
    await campusDrives.insertOne(record);
    await announceDrive(app,db,record).catch(()=>{});
    await logAudit(req, "officer", "drive.created", "drive", record._id, inst._id, {
      companyName: record.companyName,
      role: record.role,
      status: record.status,
    });
    await safeCacheInvalidate(app.locals.cache, `inst:${String(inst._id)}:`);
    res.status(201).json(publicDrive(record, inst.name));
  });

  app.put("/api/officer/drives/:driveId", async (req, res) => {
    const id = req.params.driveId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid drive ID." });
    const existing = await campusDrives.findOne({ _id: new ObjectId(id) });
    if (!existing) return res.status(404).json({ error: "Drive not found." });
    const resolved = await resolveOfficerInstitution(req, String(existing.institutionId));
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    if (existing.status === "archived") {
      return res.status(409).json({ error: "Archived drives are read-only." });
    }
    const { value, error } = validateDrive(req.body);
    if (error) return res.status(400).json({ error });
    const updated = await campusDrives.findOneAndUpdate(
      { _id: existing._id, institutionId: existing.institutionId },
      { $set: { ...value, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    await logAudit(req, "officer", "drive.updated", "drive", updated._id, existing.institutionId, {
      companyName: updated.companyName,
      status: updated.status,
    });
    await safeCacheInvalidate(app.locals.cache, `inst:${String(existing.institutionId)}:`);
    if (existing.status !== "open") await announceDrive(app,db,updated).catch(()=>{});
    res.json(publicDrive(updated, resolved.institution.name));
  });

  app.delete("/api/officer/drives/:driveId", async (req, res) => {
    const id = req.params.driveId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid drive ID." });
    const existing = await campusDrives.findOne({ _id: new ObjectId(id) });
    if (!existing) return res.status(404).json({ error: "Drive not found." });
    const resolved = await resolveOfficerInstitution(req, String(existing.institutionId));
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    if (existing.status === "archived") {
      return res.status(409).json({ error: "Archived drives cannot be deleted." });
    }
    await campusDrives.deleteOne({ _id: existing._id, institutionId: existing.institutionId });
    await logAudit(req, "officer", "drive.deleted", "drive", existing._id, existing.institutionId, {
      companyName: existing.companyName,
    });
    await safeCacheInvalidate(app.locals.cache, `inst:${String(existing.institutionId)}:`);
    res.sendStatus(204);
  });

  app.get("/api/officer/students", async (req, res) => {
    const resolved = await resolveOfficerInstitution(req, req.query.institutionId);
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    const inst = resolved.institution;
    const allMems = await memberships
      .find({ institutionId: inst._id, role: "student", status: { $in: ["active", "pending"] } })
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();
    const userIds = allMems.map((m) => m.userId);
    // Strict projection: never read notes, documents, applications, secrets, or unapproved data.
    const userDocs = userIds.length
      ? await users
          .find(
            { _id: { $in: userIds } },
            {
              projection: {
                email: 1,
                "profile.name": 1,
                "profile.branch": 1,
                "profile.graduationYear": 1,
                "profile.cgpa": 1,
                "profile.cgpaScale": 1,
                "profile.backlogCount": 1,
                "profile.skills": 1,
                "profile.targetRoles": 1,
              },
            },
          )
          .toArray()
      : [];
    const byId = new Map(userDocs.map((u) => [String(u._id), u]));

    const approved = allMems
      .filter((m) => m.status === "active" && m.sharingApproved === true)
      .map((m) => {
        const u = byId.get(String(m.userId));
        const p = u?.profile || {};
        return {
          membershipId: String(m._id),
          email: u?.email || "",
          name: p.name || "",
          branch: p.branch || null,
          graduationYear: p.graduationYear ?? null,
          cgpa: p.cgpa ?? null,
          cgpaScale: p.cgpaScale ?? 10,
          backlogCount: p.backlogCount ?? 0,
          skills: Array.isArray(p.skills) ? p.skills : [],
          targetRoles: Array.isArray(p.targetRoles) ? p.targetRoles : [],
          verifiedAcademic: m.verifiedAcademic
            ? {
                cgpa: m.verifiedAcademic.cgpa ?? null,
                cgpaScale: m.verifiedAcademic.cgpaScale ?? null,
                backlogCount: m.verifiedAcademic.backlogCount ?? null,
                branch: m.verifiedAcademic.branch ?? null,
                graduationYear: m.verifiedAcademic.graduationYear ?? null,
                qualification: m.verifiedAcademic.qualification ?? null,
                verifiedAt: m.verifiedAcademic.verifiedAt || null,
              }
            : null,
        };
      });

    const pendingRequests = allMems
      .filter((m) => m.status === "pending")
      .map((m) => ({
        membershipId: String(m._id),
        email: byId.get(String(m.userId))?.email || "",
        status: m.status,
        requestedAt: m.createdAt,
      }));

    const activeHiddenCount = allMems.filter((m) => m.status === "active" && !m.sharingApproved).length;

    res.json({
      institution: publicInstitution(inst),
      approved,
      pendingRequests,
      activeHiddenCount,
    });
  });

  app.patch("/api/officer/memberships/:id", async (req, res) => {
    const id = req.params.id;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid membership ID." });
    const status = req.body?.status;
    if (!["active", "revoked"].includes(status)) {
      return res.status(400).json({ error: "Officers can only set student membership status to active or revoked." });
    }
    if ("role" in (req.body || {}) && req.body.role !== "student") {
      return res.status(403).json({ error: "Officers cannot change membership roles." });
    }
    const existing = await memberships.findOne({ _id: new ObjectId(id) });
    if (!existing) return res.status(404).json({ error: "Membership not found." });
    const resolved = await resolveOfficerInstitution(req, existing.institutionId ? String(existing.institutionId) : "invalid");
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    if (existing.role !== "student") {
      return res.status(403).json({ error: "Officers can only manage student memberships." });
    }
    const updated = await memberships.findOneAndUpdate(
      { _id: existing._id, institutionId: existing.institutionId, role: "student" },
      { $set: { status, approvedBy: req.ownerId, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    if (status === "revoked") onMembershipRevoked?.(updated.userId);
    await logAudit(req, "officer", "membership." + status, "membership", updated._id, existing.institutionId, {
      targetUserId: String(updated.userId),
      role: "student",
    });
    res.json(publicMembership(updated));
  });

  app.get("/api/officer/schedules", async (req, res) => {
    const resolved = await resolveOfficerInstitution(req, req.query.institutionId);
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    const inst = resolved.institution;
    const rows = await campusDrives
      .find({ institutionId: inst._id, scheduleAt: { $ne: null } })
      .sort({ scheduleAt: 1 })
      .limit(100)
      .toArray();
    res.json({
      institution: publicInstitution(inst),
      items: rows.map((d) => publicDrive(d, inst.name)),
    });
  });

  app.get("/api/officer/reports", async (req, res) => {
    const resolved = await resolveOfficerInstitution(req, req.query.institutionId);
    if (resolved.error) return res.status(resolved.status).json({ error: resolved.error });
    const inst = resolved.institution;
    const [drives, approvedMems] = await Promise.all([
      campusDrives.find({ institutionId: inst._id }).toArray(),
      memberships
        .find({ institutionId: inst._id, role: "student", status: "active", sharingApproved: true })
        .toArray(),
    ]);
    const userIds = approvedMems.map((m) => m.userId);
    const profiles = userIds.length
      ? await users
          .find(
            { _id: { $in: userIds } },
            { projection: { "profile.branch": 1, "profile.graduationYear": 1, "profile.cgpa": 1, "profile.cgpaScale": 1 } },
          )
          .toArray()
      : [];
    const byBranch = {};
    const byYear = {};
    let cgpaSum = 0;
    let cgpaCount = 0;
    for (const u of profiles) {
      const branch = u.profile?.branch || "Unspecified";
      byBranch[branch] = (byBranch[branch] || 0) + 1;
      const year = u.profile?.graduationYear ? String(u.profile.graduationYear) : "Unspecified";
      byYear[year] = (byYear[year] || 0) + 1;
      if (typeof u.profile?.cgpa === "number" && (u.profile?.cgpaScale ?? 10) === 10) {
        cgpaSum += u.profile.cgpa;
        cgpaCount += 1;
      }
    }
    const driveByStatus = { draft: 0, open: 0, closed: 0, archived: 0 };
    for (const d of drives) {
      if (d.status in driveByStatus) driveByStatus[d.status] += 1;
    }
    res.json({
      institution: publicInstitution(inst),
      drives: { total: drives.length, byStatus: driveByStatus },
      students: {
        approvedCount: approvedMems.length,
        byBranch,
        byGraduationYear: byYear,
        averageCgpaScale10: cgpaCount ? Math.round((cgpaSum / cgpaCount) * 100) / 100 : null,
        cgpaSampleSize: cgpaCount,
      },
    });
  });

  // ---- Admin routes (platform-wide, live MongoDB check) ----
  app.use("/api/admin", authenticate, requireVerified, requireCampusRole("admin"));

  app.get("/api/admin/overview", async (req, res) => {
    const [totalUsers, totalInstitutions, activeMemberships, pendingMemberships, revokedMemberships, totalCompanies, totalDrives, auditCount] =
      await Promise.all([
        users.countDocuments(),
        institutions.countDocuments(),
        memberships.countDocuments({ status: "active" }),
        memberships.countDocuments({ status: "pending" }),
        memberships.countDocuments({ status: "revoked" }),
        companies.countDocuments(),
        campusDrives.countDocuments(),
        campusAuditLogs.countDocuments(),
      ]);
    res.json({
      counts: {
        totalUsers,
        totalInstitutions,
        activeMemberships,
        pendingMemberships,
        revokedMemberships,
        totalCompanies,
        totalDrives,
        auditCount,
      },
    });
  });

  app.get("/api/admin/institutions", async (req, res) => {
    const rows = await institutions.find({}).sort({ name: 1 }).limit(200).toArray();
    res.json({ items: rows.map(publicInstitution) });
  });

  app.post("/api/admin/institutions", async (req, res) => {
    const { value, error } = validateInstitution(req.body);
    if (error) return res.status(400).json({ error });
    const now = new Date();
    const record = { _id: new ObjectId(), ...value, createdAt: now, updatedAt: now };
    try {
      await institutions.insertOne(record);
    } catch (err) {
      if (err.code === 11000) return res.status(409).json({ error: "An institution with this slug already exists." });
      throw err;
    }
    await logAudit(req, "admin", "institution.created", "institution", record._id, record._id, {
      name: record.name,
      slug: record.slug,
    });
    res.status(201).json(publicInstitution(record));
  });

  app.patch("/api/admin/institutions/:id", async (req, res) => {
    const id = req.params.id;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid institution ID." });
    const { value, error } = validateInstitution(req.body);
    if (error) return res.status(400).json({ error });
    try {
      const updated = await institutions.findOneAndUpdate(
        { _id: new ObjectId(id) },
        { $set: { name: value.name, domain: value.domain, updatedAt: new Date() } },
        { returnDocument: "after" },
      );
      if (!updated) return res.status(404).json({ error: "Institution not found." });
      await logAudit(req, "admin", "institution.updated", "institution", updated._id, updated._id, {
        name: updated.name,
      });
      res.json(publicInstitution(updated));
    } catch (err) {
      if (err.code === 11000) return res.status(409).json({ error: "Institution slug already in use." });
      throw err;
    }
  });

  app.get("/api/admin/memberships", async (req, res) => {
    const filter = {};
    if (typeof req.query.status === "string" && MEMBERSHIP_STATUSES.includes(req.query.status)) {
      filter.status = req.query.status;
    }
    if (typeof req.query.role === "string" && CAMPUS_ROLES.includes(req.query.role)) {
      filter.role = req.query.role;
    }
    if (typeof req.query.institutionId === "string" && ObjectId.isValid(req.query.institutionId)) {
      filter.institutionId = new ObjectId(req.query.institutionId);
    }
    const rows = await memberships.find(filter).sort({ updatedAt: -1 }).limit(200).toArray();
    const userIds = [...new Set(rows.map((m) => String(m.userId)))].map((s) => new ObjectId(s));
    const userDocs = userIds.length
      ? await users.find({ _id: { $in: userIds } }, { projection: { email: 1 } }).toArray()
      : [];
    const emailMap = new Map(userDocs.map((u) => [String(u._id), u.email]));
    res.json({
      items: rows.map((m) => publicMembership(m, emailMap.get(String(m.userId)) || "")),
    });
  });

  app.post("/api/admin/memberships", async (req, res) => {
    const email = normalize(req.body?.email);
    const role = req.body?.role;
    const status = req.body?.status ?? "active";
    const rawInstId = req.body?.institutionId ?? null;
    if (!email) return res.status(400).json({ error: "Enter an existing user email." });
    if (!CAMPUS_ROLES.includes(role)) return res.status(400).json({ error: "Choose student, officer, or admin." });
    if (!MEMBERSHIP_STATUSES.includes(status)) return res.status(400).json({ error: "Choose active, pending, or revoked." });

    const user = await users.findOne({ email }, { projection: { _id: 1, email: 1 } });
    if (!user) return res.status(404).json({ error: "User account not found." });

    let institutionId = null;
    let institutionName = "Platform";
    if (role !== "admin" || (rawInstId !== null && rawInstId !== "")) {
      if (typeof rawInstId !== "string" || !ObjectId.isValid(rawInstId)) {
        return res.status(400).json({ error: "Select a valid institution for student or officer memberships." });
      }
      const inst = await institutions.findOne({ _id: new ObjectId(rawInstId) });
      if (!inst) return res.status(404).json({ error: "Institution not found." });
      institutionId = inst._id;
      institutionName = inst.name;
    }

    const now = new Date();
    const doc = await memberships.findOneAndUpdate(
      { userId: user._id, institutionId },
      {
        $set: {
          institutionName,
          role,
          status,
          approvedBy: req.ownerId,
          updatedAt: now,
        },
        $setOnInsert: {
          _id: new ObjectId(),
          sharingApproved: false,
          createdAt: now,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
    await logAudit(req, "admin", "membership.assigned", "membership", doc._id, institutionId, {
      email: user.email,
      role,
      status,
      institutionName,
    });
    res.status(201).json(publicMembership(doc, user.email));
  });

  app.patch("/api/admin/memberships/:id", async (req, res) => {
    const id = req.params.id;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid membership ID." });
    const existing = await memberships.findOne({ _id: new ObjectId(id) });
    if (!existing) return res.status(404).json({ error: "Membership not found." });

    const nextRole = req.body?.role ?? existing.role;
    const nextStatus = req.body?.status ?? existing.status;
    if (!CAMPUS_ROLES.includes(nextRole)) return res.status(400).json({ error: "Choose student, officer, or admin." });
    if (!MEMBERSHIP_STATUSES.includes(nextStatus)) return res.status(400).json({ error: "Choose active, pending, or revoked." });
    if (nextRole !== "admin" && !existing.institutionId) {
      return res.status(400).json({ error: "Platform-level memberships can only have the admin role." });
    }

    // Prevent revoking or demoting the last active platform admin.
    if (existing.role === "admin" && existing.status === "active" && (nextRole !== "admin" || nextStatus !== "active")) {
      const otherAdmins = await memberships.countDocuments({
        _id: { $ne: existing._id },
        role: "admin",
        status: "active",
      });
      if (otherAdmins === 0) {
        return res.status(409).json({ error: "Cannot revoke or demote the last active admin." });
      }
    }

    const updated = await memberships.findOneAndUpdate(
      { _id: existing._id },
      { $set: { role: nextRole, status: nextStatus, approvedBy: req.ownerId, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    if (nextStatus === "revoked") onMembershipRevoked?.(updated.userId);
    const u = await users.findOne({ _id: updated.userId }, { projection: { email: 1 } });
    await logAudit(req, "admin", "membership.updated", "membership", updated._id, updated.institutionId, {
      email: u?.email || "",
      fromRole: existing.role,
      role: nextRole,
      fromStatus: existing.status,
      status: nextStatus,
    });
    res.json(publicMembership(updated, u?.email || ""));
  });

  app.get("/api/admin/companies", async (req, res) => {
    if ((await companies.countDocuments()) === 0) {
      await seedSampleCompanies(db);
    }
    const rows = await companies.find({}).sort({ name: 1 }).limit(200).toArray();
    res.json({
      items: rows.map((c) => ({
        id: String(c._id),
        slug: c.slug,
        name: c.name,
        website: c.website || "",
        roles: c.roles || [],
        eligibility: c.eligibility || "",
        recruitmentRounds: c.recruitmentRounds || [],
        updatedAt: c.updatedAt,
      })),
    });
  });

  app.post("/api/admin/companies", async (req, res) => {
    const { value, error } = validateCompany(req.body);
    if (error) return res.status(400).json({ error });
    const now = new Date();
    const doc = await companies.findOneAndUpdate(
      { slug: value.slug },
      { $set: { ...value, updatedAt: now }, $setOnInsert: { _id: new ObjectId(), createdAt: now } },
      { upsert: true, returnDocument: "after" },
    );
    await logAudit(req, "admin", "company.saved", "company", doc._id, null, { name: doc.name, slug: doc.slug });
    res.status(201).json({ id: String(doc._id), ...value });
  });

  app.put("/api/admin/companies/:id", async (req, res) => {
    const id = req.params.id;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid company ID." });
    const { value, error } = validateCompany(req.body);
    if (error) return res.status(400).json({ error });
    try {
      const updated = await companies.findOneAndUpdate(
        { _id: new ObjectId(id) },
        { $set: { ...value, updatedAt: new Date() } },
        { returnDocument: "after" },
      );
      if (!updated) return res.status(404).json({ error: "Company not found." });
      await logAudit(req, "admin", "company.updated", "company", updated._id, null, { name: updated.name });
      res.json({ id: String(updated._id), ...value });
    } catch (err) {
      if (err.code === 11000) return res.status(409).json({ error: "Another company uses this name/slug." });
      throw err;
    }
  });

  app.delete("/api/admin/companies/:id", async (req, res) => {
    const id = req.params.id;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid company ID." });
    const deleted = await companies.findOneAndDelete({ _id: new ObjectId(id) });
    if (!deleted) return res.status(404).json({ error: "Company not found." });
    await logAudit(req, "admin", "company.deleted", "company", deleted._id, null, { name: deleted.name });
    res.sendStatus(204);
  });

  app.get("/api/admin/activity", async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const rows = await campusAuditLogs.find({}).sort({ createdAt: -1 }).limit(limit).toArray();
    res.json({ items: rows.map(publicAudit) });
  });

  installEligibility(app, db, { resolveOfficerInstitution, logAudit });
  installDriveWorkflow(app, db, { resolveOfficerInstitution, logAudit, publicDrive, getStorage });
  installPlacements(app, db, { resolveOfficerInstitution, logAudit, getNotifications });
}
