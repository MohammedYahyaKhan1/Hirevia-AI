import { security, deviceLabel } from "./security.js";
import { googleRoutes } from "./google.js";
import { challenges, normalize, validPassword } from "./challenges.js";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import cookieParser from "cookie-parser";
import { rateLimit } from "express-rate-limit";
import { randomBytes, createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { validateProfile } from "./profile.js";

export function collections(db, prefix = "") {
  return Object.fromEntries(["campusDemo", "users", "sessions", "reminderJobs", "applications", "interviews", "oauthFlows", "mfaChallenges", "notifications", "pushSubscriptions", "emailUpdates", "documents", "resumeAnalyses", "savedJobDescriptions", "learningPlans", "coverLetters", "mockInterviews", "careerFeedback", "jobListings", "savedJobs", "dismissedRecommendations", "companies", "interviewExperiences", "offers", "extensionTokens", "prepAttempts", "prepBookmarks", "prepPractice", "codingProblems", "codingSubmissions", "institutions", "memberships", "campusDrives", "campusAuditLogs", "eligibilityRuleVersions", "driveApplications", "driveSchedules", "driveResults", "chatConversations", "chatMessages", "auditLogs", "auditSettings"].map(
    name => [name, db.collection(prefix + name)],
  ));
}

export async function ensureIndexes({ users, sessions, reminderJobs, applications, interviews, oauthFlows, mfaChallenges, notifications, pushSubscriptions, emailUpdates, documents, resumeAnalyses, savedJobDescriptions, learningPlans, coverLetters, mockInterviews, careerFeedback, jobListings, savedJobs, dismissedRecommendations, companies, interviewExperiences, offers, extensionTokens, prepAttempts, prepBookmarks, prepPractice, codingProblems, codingSubmissions, institutions, memberships, campusDrives, campusAuditLogs, eligibilityRuleVersions, driveApplications, driveSchedules, driveResults, chatConversations, chatMessages, auditLogs }) {
  await auditLogs.createIndex({ createdAt: -1 });
  await auditLogs.createIndex({ institutionId: 1, createdAt: -1 });
  await auditLogs.createIndex({ category: 1, outcome: 1, createdAt: -1 });
  await auditLogs.createIndex({ actorEmail: 1, createdAt: -1 });
  await auditLogs.createIndex({ requestId: 1 });
  await auditLogs.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await chatConversations.createIndex({ driveId: 1, participantIds: 1 });
  await chatConversations.createIndex({ institutionId: 1, driveId: 1, updatedAt: -1 });
  await chatMessages.createIndex({ conversationId: 1, senderId: 1, clientMessageId: 1 }, { unique: true });
  await chatMessages.createIndex({ conversationId: 1, seq: -1 }, { unique: true });
  await driveSchedules.createIndex({ institutionId: 1, studentId: 1, start: 1, end: 1 });
  await driveSchedules.createIndex({ driveId: 1, round: 1, start: 1 });
  await driveSchedules.createIndex({ driveApplicationId: 1, round: 1 }, { unique: true });
  await driveResults.createIndex({ driveApplicationId: 1 }, { unique: true });
  await driveResults.createIndex({ institutionId: 1, driveId: 1, published: 1 });
  await driveResults.createIndex({ studentId: 1, published: 1, publishedAt: -1 });
  await driveApplications.createIndex({ driveId: 1, studentId: 1 }, { unique: true });
  await driveApplications.createIndex({ institutionId: 1, driveId: 1, submittedAt: -1 });
  await driveApplications.createIndex({ studentId: 1, submittedAt: -1 });
  await eligibilityRuleVersions.createIndex({ driveId: 1, version: -1 }, { unique: true });
  await eligibilityRuleVersions.createIndex({ institutionId: 1, createdAt: -1 });
  await institutions.createIndex({ slug: 1 }, { unique: true });
  await memberships.createIndex({ userId: 1, institutionId: 1 }, { unique: true });
  await memberships.createIndex({ institutionId: 1, role: 1, status: 1 });
  await memberships.createIndex({ userId: 1, status: 1 });
  await campusDrives.createIndex({ institutionId: 1, status: 1, scheduleAt: 1 });
  await campusDrives.createIndex({ institutionId: 1, createdAt: -1 });
  await campusAuditLogs.createIndex({ createdAt: -1 });
  await campusAuditLogs.createIndex({ institutionId: 1, createdAt: -1 });
  await codingSubmissions.createIndex({ ownerId: 1, createdAt: -1 });
  await codingSubmissions.createIndex({ ownerId: 1, problemId: 1, createdAt: -1 });
  await codingProblems.createIndex({ id: 1 }, { unique: true });
  await codingProblems.createIndex({ difficulty: 1, category: 1, title: 1 });
  await prepAttempts.createIndex({ ownerId: 1, startedAt: -1 });
  await prepAttempts.createIndex({ ownerId: 1, state: 1 });
  await prepBookmarks.createIndex({ ownerId: 1, questionId: 1 }, { unique: true });
  await prepPractice.createIndex({ ownerId: 1, questionId: 1 }, { unique: true });
  await extensionTokens.createIndex({ tokenHash: 1 }, { unique: true });
  await extensionTokens.createIndex({ ownerId: 1, createdAt: -1 });
  await extensionTokens.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await offers.createIndex({ ownerId: 1, updatedAt: -1 });
  await offers.createIndex({ ownerId: 1, acceptanceDeadline: 1 });
  await companies.createIndex({ slug: 1 }, { unique: true });
  await companies.createIndex({ name: 1 });
  await jobListings.createIndex({ company: 1, role: 1 });
  await documents.createIndex({ ownerId: 1, originalName: 1 });
  await campusDrives.createIndex({ institutionId: 1, status: 1, companyName: 1 });
  await interviewExperiences.createIndex({ companyId: 1, status: 1, createdAt: -1 });
  await interviewExperiences.createIndex({ status: 1, reportCount: -1, updatedAt: -1 });
  await interviewExperiences.createIndex({ authorId: 1, updatedAt: -1 });
  await dismissedRecommendations.createIndex({ ownerId: 1, listingId: 1 }, { unique: true });
  await jobListings.createIndex({ dedupeKey: 1 }, { unique: true });
  await jobListings.createIndex({ expiresAt: 1 });
  await jobListings.createIndex({ updatedAt: -1, _id: -1 });
  await savedJobs.createIndex({ ownerId: 1, listingId: 1 }, { unique: true });
  await savedJobs.createIndex({ ownerId: 1, createdAt: -1 });
  await mockInterviews.createIndex({ ownerId: 1, updatedAt: -1 });
  await careerFeedback.createIndex({ ownerId: 1, createdAt: -1 });
  await coverLetters.createIndex({ ownerId: 1, updatedAt: -1 });
  await savedJobDescriptions.createIndex({ ownerId: 1, updatedAt: -1 });
  await learningPlans.createIndex({ ownerId: 1, createdAt: -1 });
  await resumeAnalyses.createIndex({ ownerId: 1, createdAt: -1 });
  await resumeAnalyses.createIndex({ ownerId: 1, documentId: 1, createdAt: -1 });
  await documents.createIndex({ ownerId: 1, type: 1, createdAt: -1 });
  await documents.createIndex({ ownerId: 1, familyId: 1, version: -1 }, { unique: true });
  await documents.createIndex({ storageKey: 1 }, { unique: true });
  for (const records of [applications, interviews, offers]) {
    await records.createIndex({ ownerId: 1, sourceKey: 1 }, {
      unique: true, partialFilterExpression: { sourceKey: { $type: "string" } },
    });
  }
  await emailUpdates.createIndex({ ownerId: 1, provider: 1, providerMessageId: 1 }, { unique: true });
  await emailUpdates.createIndex({ ownerId: 1, state: 1, "mailMeta.receivedAt": -1 });
  await notifications.createIndex({ ownerId: 1, seq: -1 });
  await notifications.createIndex({ ownerId: 1, readAt: 1, seq: -1 });
  await notifications.createIndex({ ownerId: 1, dedupeKey: 1 }, {
    unique: true, partialFilterExpression: { dedupeKey: { $type: "string" } },
  });
  await pushSubscriptions.createIndex({ endpointHash: 1 }, { unique: true });
  await pushSubscriptions.createIndex({ ownerId: 1, createdAt: -1 });
  await reminderJobs.createIndex({ state: 1, next: 1 });
  await reminderJobs.createIndex({ ownerId: 1, state: 1, next: 1 });
  await reminderJobs.createIndex({ ownerId: 1, finishedAt: -1 });
  await users.createIndex({ "reminders.enabled": 1 });
  await users.createIndex({ email: 1 }, { unique: true });
  await users.createIndex({ googleSub: 1 }, { unique: true, sparse: true });
  await mfaChallenges.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await oauthFlows.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await sessions.createIndex({ userId: 1 });
  await sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await interviews.createIndex({ "sync.state": 1, "sync.next": 1 });
  await interviews.createIndex({ ownerId: 1, start: 1, end: 1 });
  await interviews.createIndex({ ownerId: 1, applicationId: 1 });
  await campusDrives.createIndex({institutionId:1,status:1,deadline:1});
  await offers.createIndex({ownerId:1,applicationId:1});
  await interviews.createIndex({ownerId:1,status:1,start:1});
  await driveApplications.createIndex({studentId:1,trackerApplicationId:1});
  await applications.createIndex({ ownerId: 1, duplicatePair: 1 });
  await applications.createIndex({ ownerId: 1, "createRequest.key": 1 }, {
    unique: true, partialFilterExpression: { "createRequest.key": { $type: "string" } },
  });
  await applications.createIndex({ ownerId: 1, updatedAt: -1, _id: -1 });
  await applications.createIndex({ ownerId: 1, stage: 1, followUp: 1 });
  await applications.createIndex({ ownerId: 1, appliedDate: -1, _id: -1 });
  await applications.createIndex({ ownerId: 1, company: 1, _id: 1 });
  await driveApplications.createIndex({ institutionId: 1, status: 1, shortlistStatus: 1 });
}

const digest = token => createHash("sha256").update(token).digest("hex");
const random = () => randomBytes(32).toString("hex");
const publicUser = ({ _id, email, role, emailVerified = false, googleSub, passwordHash }) => ({
  id: _id, email, role, emailVerified, googleLinked: !!googleSub, hasPassword: !!passwordHash,
});
const unauthorized = res => res.status(401).json({ error: "Please sign in again." });
const lifetime = 7 * 86400000;

export function installAuth(app, db, secret, mailbox, google, encryptionKey) {
  const { users, sessions } = db;
  const codes = challenges({ users, sessions }, secret, mailbox);
  if (!secret || secret.length < 32) throw Error("Set JWT_SECRET (32+ characters).");
  const options = { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production" };
  const refreshOptions = { ...options, path: "/api/auth" };
  const dummy = bcrypt.hashSync(random(), 12);
  const limit = rateLimit({
    windowMs: 15 * 60000, limit: 20,
    message: { error: "Too many attempts. Try again in 15 minutes." },
  });

  app.use("/api", cookieParser(), (req, res, next) => {
    res.set("Cache-Control", "no-store");
    // Cross-origin forms cannot send this header. Keep CORS disabled.
    if (!["GET", "HEAD"].includes(req.method) &&
        (req.get("X-Shortlane") !== "1" ||
         (req.get("Sec-Fetch-Site") && req.get("Sec-Fetch-Site") !== "same-origin")))
      return res.status(403).json({ error: "Invalid request origin." });
    next();
  });

  function issue(res, user, session, token, status = 200, payload) {
    const access = jwt.sign({ sub: String(user._id), sid: String(session._id) },
      secret, { expiresIn: "10m", algorithm: "HS256" });
    res.cookie("access", access, { ...options, maxAge: 600000 });
    res.cookie("refresh", session._id + "." + token, { ...refreshOptions, expires: session.expiresAt });
    if (status === 303) return res.redirect(303, "/?google=signed-in");
    res.status(status).json(payload ?? publicUser(user));
  }

  async function fullSession(res, user, status, payload) {
    const token = random();
    const session = { _id: new ObjectId(), userId: user._id, sessionVersion: user.sessionVersion ?? 0,
      device: deviceLabel(res.req), lastActive: new Date(), authenticatedAt: new Date(),
      refreshHash: digest(token), expiresAt: new Date(Date.now() + lifetime) };
    await sessions.insertOne(session);
    issue(res, user, session, token, status, payload);
  }

  function credentials(register) {
    return async (req, res) => {
      const { email: raw, password } = req.body || {};
      const email = normalize(raw);
      const valid = email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
        && validPassword(password);
      let user;
      if (register) {
        if (!valid) return res.status(400).json({ error: "Enter a valid email and a password of at least 8 characters (maximum 72 bytes)." });
        user = { _id: new ObjectId(), email, role: "student", emailVerified: false, passwordHash: await bcrypt.hash(password, 12) };
        try {
          await users.insertOne(user);
        } catch (err) {
          if (err.code !== 11000) throw err;
          return res.status(409).json({ error: "Unable to register this email." });
        }
        await codes.send(user, "verify");
        await app.locals.audit?.record({
          req, actorId: user._id, actorEmail: user.email, actorRole: user.role,
          scope: "personal", category: "auth", action: "auth.register",
          targetType: "user", targetId: user._id, outcome: "success",
        });
      } else {
        user = valid && await users.findOne({ email });
        const match = await bcrypt.compare(valid ? password : "", user?.passwordHash || dummy);
        if (!user?.passwordHash || !match) {
          await app.locals.audit?.record({
            req, actorId: user?._id ?? null, actorEmail: email || null, actorRole: user?.role || "anonymous",
            scope: "personal", category: "auth", action: "auth.login",
            targetType: "user", targetId: user?._id || "", outcome: "denied",
            metadata: { reason: "invalid_credentials" },
          });
          return res.status(401).json({ error: "Invalid email or password." });
        }
        await app.locals.audit?.record({
          req, actorId: user._id, actorEmail: user.email, actorRole: user.role,
          scope: "personal", category: "auth", action: "auth.login",
          targetType: "user", targetId: user._id, outcome: "success",
        });
      }
      await signIn(res, user, register ? 201 : 200);
    };
  }
  app.post("/api/auth/register", limit, credentials(true));
  app.post("/api/auth/login", limit, credentials(false));

  function refreshKey(req) {
    const value = req.cookies.refresh;
    if (typeof value !== "string" || !/^[a-f0-9]{24}\.[a-f0-9]{64}$/.test(value)) return null;
    return { _id: new ObjectId(value.slice(0, 24)), refreshHash: digest(value.slice(25)) };
  }
  function claims(req) {
    try {
      const { sid, sub } = jwt.verify(req.cookies.access, secret, { algorithms: ["HS256"] });
      return { _id: new ObjectId(sid), userId: new ObjectId(sub) };
    } catch {
      return null;
    }
  }
  app.post("/api/auth/refresh", async (req, res) => {
    const key = refreshKey(req);
    const token = random();
    const session = key && await sessions.findOneAndUpdate(
      { ...key, expiresAt: { $gt: new Date() } },
      { $set: { refreshHash: digest(token), lastActive: new Date() } },
    );
    const user = session && await users.findOne({ _id: session.userId });
    if (!user || (session.sessionVersion ?? 0) !== (user.sessionVersion ?? 0)) return unauthorized(res);
    issue(res, user, session, token);
  });
  app.post("/api/auth/logout", async (req, res) => {
    const keys = [claims(req), refreshKey(req)].filter(Boolean);
    if (keys.length) {
      await sessions.deleteMany({ $or: keys });
      for (const key of keys) app.locals.disconnectSession?.(key._id);
    }
    const actor = keys[0]?.userId ?? null;
    await app.locals.audit?.record({
      req, actorId: actor, actorRole: actor ? "user" : "anonymous",
      scope: "personal", category: "auth", action: "auth.logout",
      targetType: "session", targetId: keys[0]?._id || "", outcome: "success",
    });
    res.clearCookie("access", options).clearCookie("refresh", refreshOptions).sendStatus(204);
  });
  async function authenticate(req, res, next) {
    const key = claims(req);
    const session = key && await sessions.findOneAndUpdate(
      { ...key, expiresAt: { $gt: new Date() } },
      // Validate every request, but avoid writing once per parallel dashboard query.
      [{ $set: { lastActive: { $cond: [
        { $lt: [{ $ifNull: ["$lastActive", new Date(0)] }, new Date(Date.now()-30000)] }, new Date(), "$lastActive",
      ] } } }],
      { returnDocument: 'after' });
    const user = session && await users.findOne({ _id: key.userId });
    if (!user || (session.sessionVersion ?? 0) !== (user.sessionVersion ?? 0))
      return unauthorized(res);
    req.session = session;
    req.sessionId = session._id;
    req.user = user;
    req.ownerId = key.userId;
    next();
  }
  const signIn = security(app, db, { authenticate, fullSession, options, encryptionKey });
  app.locals.authenticate = authenticate;
  googleRoutes(app, google, db, { authenticate, limit, signIn, publicUser });
  codes.routes(app, authenticate, publicUser);
  app.get("/api/auth/me", authenticate, async (req,res)=>{
    const user=publicUser(req.user);
    if(req.query.bootstrap==="1" && req.user.emailVerified) {
      user.activeRoles=await db.memberships.distinct("role",{userId:req.ownerId,status:"active"});
      if(req.user.role==="student" && !user.activeRoles.includes("student")) user.activeRoles.push("student");
      user.googleEnabled=app.locals.googleEnabled(req);
    }
    res.json(user);
  });
  app.use(["/api/applications", "/api/me/profile", "/api/analytics", "/api/goals", "/api/exports", "/api/interviews", "/api/calendar", "/api/me/reminders", "/api/notifications", "/api/email-updates", "/api/documents", "/api/resume-analyzer", "/api/skill-gap", "/api/cover-letters", "/api/mock-interviews", "/api/career-feedback", "/api/jobs", "/api/recommendations", "/api/companies", "/api/offers", "/api/prep", "/api/coding"], authenticate, (req, res, next) => {
    if (req.user.emailVerified !== true)
      return res.status(403).json({ error: "Verify your email to continue." });
    next();
  });
  app.use(["/api/me/profile", "/api/goals", "/api/exports", "/api/interviews", "/api/calendar", "/api/me/reminders", "/api/notifications", "/api/email-updates", "/api/documents", "/api/resume-analyzer", "/api/skill-gap", "/api/cover-letters", "/api/mock-interviews", "/api/career-feedback", "/api/jobs", "/api/recommendations", "/api/companies", "/api/offers", "/api/prep", "/api/coding"], (req, res, next) => {
    if (req.user.role !== "student") return res.status(403).json({ error: "Student account required." });
    next();
  });
  function sendProfile(res, user) {
    const profile = user.profile || {};
    res.json({
      profile: {
        name: profile.name ?? "",
        college: profile.college ?? null,
        branch: profile.branch ?? null,
        graduationYear: profile.graduationYear ?? null,
        cgpa: profile.cgpa ?? null,
        cgpaScale: profile.cgpaScale ?? 10,
        backlogCount: profile.backlogCount ?? 0,
        experience: profile.experience ?? null,
        skills: profile.skills ?? [],
        targetRoles: profile.targetRoles ?? [],
        salaryRange: profile.salaryRange ?? null,
        preferredCities: profile.preferredCities ?? [],
        workMode: profile.workMode ?? "any",
        timeZone: profile.timeZone ?? null,
        notificationPreferences: {
          email: profile.notificationPreferences?.email ?? true,
          jobAlerts: profile.notificationPreferences?.jobAlerts ?? true,
          applicationReminders: profile.notificationPreferences?.applicationReminders ?? true,
        },
      },
      verifiedRecords: Array.isArray(user.verifiedRecords) ? user.verifiedRecords : [],
    });
  }
  app.get("/api/me/profile", (req, res) => sendProfile(res, req.user));
  app.put("/api/me/profile", async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length)
      return res.status(400).json({ error: "Enter profile details." });
    const existing = req.user.profile;
    const { value, error } = validateProfile({ ...existing, ...body });
    if (error) return res.status(400).json({ error });
    const updateSet = { profile: value };
    if (value.notificationPreferences && typeof value.notificationPreferences.email === "boolean") {
      updateSet["notificationSettings.emailEnabled"] = value.notificationPreferences.email;
    }
    const user = await users.findOneAndUpdate(
      { _id: req.ownerId, role: "student", emailVerified: true, profile: existing ?? null },
      { $set: updateSet }, { returnDocument: "after" },
    );
    if (!user) return res.status(409).json({ error: "Profile changed. Reopen settings and try again." });
    sendProfile(res, user);
  });
}
