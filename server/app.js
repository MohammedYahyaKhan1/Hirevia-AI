import compression from "compression";
import { summaryRoute } from "./summary.js";
import { dashboardContext } from "./tracking.js";
import { openStatuses, interviewSummary } from "../interviewRounds.js";
import { submitted } from "./inbox.js";
import { installDemo } from "./demo.js";
import { createCache, safeCacheInvalidate } from "./cache.js";
import { attachRequestId, createAuditService, installAuditRoutes } from "./audit.js";
import { installGlobalSearch } from "./globalSearch.js";
import { createChatService, installChat } from "./chat.js";
import { installCampus } from "./campus.js";
import { installCoding } from "./coding.js";
import { installPrep } from "./prep.js";
import { installExtensionRoutes } from "./extension.js";
import { installOffers } from "./offers.js";
import { installCompanies } from "./companies.js";
import { installRecommendations } from "./recommendations.js";
import { installJobs } from "./jobs.js";
import { installMockInterviews } from "./mockInterviews.js";
import { installCoverLetters } from "./coverLetters.js";
import { installSkillGap } from "./skillGap.js";
import { installResumeAnalyzer } from "./resumeAnalyzer.js";
import { installCareerFeedback } from "./careerFeedback.js";
import { createAiAdapter } from "./aiAdapter.js";
import { installDocuments } from "./documents.js";
import { gmailProvider } from "./gmailProvider.js";
import { installEmailUpdates } from "./emailUpdates.js";
import { createNotificationService, installNotifications } from "./notifications.js";
import { attachSockets } from "./sockets.js";
import { webPushAdapter } from "./push.js";
import { installReminders } from "./reminders.js";
import { calendarGoogle } from "./calendarGoogle.js";
import { installCalendar } from "./calendar.js";
import { queued, startCalendarWorker } from "./calendarSync.js";
import { installInterviews } from "./interviews.js";
import { installExports } from "./exports.js";
import { installGoals } from "./goals.js";
import { analytics } from "./analytics.js";
import { findDuplicate, publicApplication as display, writeChecks } from "./duplicates.js";
import { searchApplications } from "./search.js";
import { googleProvider } from "./google.js";
import { smtpMailbox } from "./mail.js";
import { installAuth } from "./auth.js";
import express from "express";
import { ObjectId } from "mongodb";
import { validate } from "../fields.js";

export function createApp(db, secret = process.env.JWT_SECRET, mailbox = smtpMailbox(), google = googleProvider(), encryptionKey = process.env.MFA_ENCRYPTION_KEY, calendar = calendarGoogle(), options = {}) {
  const env = options.env ?? process.env;
  const aiAdapter = options.aiAdapter ?? createAiAdapter(env);
  const collection = db.applications;
  const writes = writeChecks(collection);
  const app = express();
  const route = "/api/applications";
  const push = options.push ?? webPushAdapter(env);
  let sockets = null;
  const notifications = createNotificationService(db, {
    mailbox,
    push,
    getIO: () => sockets?.io ?? null,
    env,
  });
  const chatService = createChatService(db, { getSockets: () => sockets });
  app.locals.notifications = notifications;
  app.locals.chatService = chatService;
  app.locals.attachSockets = (httpServer) => {
    sockets = attachSockets(httpServer, db, secret, notifications, chatService);
    app.locals.disconnectSession = sockets.disconnectSession;
    app.locals.disconnectUser = sockets.disconnectUser;
    app.locals.evictChatUser = sockets.evictChatUser;
    return sockets;
  };
  const cache = options.cache ?? createCache(env);
  app.locals.cache = cache;
  const audit = createAuditService(db, { env });
  app.locals.audit = audit;
  app.use(compression({threshold:1024, level:4}));
  app.use("/api", (req,res,next) => {
    res.set("Cache-Control","private, no-store");
    next();
  }, attachRequestId);
  app.use(express.json({ limit: "16kb" }));
  installAuth(app, db, secret, mailbox, google, encryptionKey);
  app.use("/api", (req, res, next) => {
    const module = req.path.split("/")[1];
    if (["POST","PUT","PATCH","DELETE"].includes(req.method) &&
        (["applications","interviews","offers","email-updates","campus","jobs"].includes(module) ||
         (module === "notifications" && ["apply","accept","save","dismiss"].includes(req.body?.action)))) {
      res.once("finish", () => {
        if (req.ownerId && res.statusCode >= 200 && res.statusCode < 300)
          notifications.emit(req.ownerId, "tracker:changed", { module });
      });
    }
    next();
  });
  installNotifications(app, db, notifications);
  installEmailUpdates(app, db, options.gmail ?? gmailProvider(env), { notifications });
  installDocuments(app, db, options.storage);
  installResumeAnalyzer(app, db, {
    storage: app.locals.documentStorage,
    aiAdapter,
    env,
  });
  installCareerFeedback(app, db, { aiAdapter, env });
  installSkillGap(app, db);
  installCoverLetters(app, db, {
    storage: app.locals.documentStorage,
    aiAdapter,
    env,
  });
  installMockInterviews(app, db, {
    storage: app.locals.documentStorage,
    aiAdapter,
    env,
  });
  installJobs(app, db, {
    jobFeed: options.jobFeed,
    env,
  });
  installRecommendations(app, db);
  installCompanies(app, db, { env, moderators: options.moderators });
  installOffers(app, db);
  installExtensionRoutes(app, db, { authenticate: app.locals.authenticate });
  installPrep(app, db, { clock: options.prepClock });
  installCoding(app, db, { codeRunner: options.codeRunner, env });
  installCampus(app, db, {
    authenticate: app.locals.authenticate,
    getStorage: () => app.locals.documentStorage,
    getNotifications: () => app.locals.notifications,
    onMembershipRevoked: (userId) => app.locals.evictChatUser?.(userId),
  });
  installDemo(app, db, () => sockets);
  installChat(app, db, chatService, { authenticate: app.locals.authenticate, getSockets: () => sockets });
  installGlobalSearch(app, db, { authenticate: app.locals.authenticate });
  installAuditRoutes(app, db, audit, { authenticate: app.locals.authenticate });
  installGoals(app, db);
  installReminders(app, db);
  installInterviews(app, db);
  installCalendar(app, db, calendar);
  app.locals.calendarWorker = () => startCalendarWorker(db, calendar);
  installExports(app, collection);
  app.get("/api/analytics", analytics(collection, cache));
  app.get("/api/applications/summary", summaryRoute(db));
  app.get("/api/applications/dashboard", async (req, res) => {
    const owner = { ownerId: req.ownerId };
    const [items, interviews, offers] = await Promise.all([
      collection.find(owner, { projection: { history: 0, duplicatePair: 0, createRequest: 0, editRequest: 0, editTimes: 0 } })
        .sort({ updatedAt: -1, _id: -1 }).toArray(),
      db.interviews.find(owner, { projection: {
        applicationId: 1, status: 1, start: 1, end: 1, round: 1, mode: 1,
      } }).toArray(),
      db.offers.find(owner, { projection: {
        applicationId: 1, company: 1, role: 1, annualCtc: 1, offerDate: 1, acceptanceStatus: 1, acceptanceDeadline: 1,
      } }).toArray(),
    ]);
    const deadlines = await dashboardContext(db, req.ownerId, items, interviews, offers);
    let timeZone = req.user.profile?.timeZone || req.query.timeZone || "UTC";
    try { timeZone = new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone; }
    catch { timeZone = "UTC"; }
    res.set("Cache-Control", "no-store").json({
      items: items.map(item => ({ ...item, version: item.version ?? 0 })), interviews, offers,
      deadlines, timeZone, interviewCounts: interviewSummary(items, interviews, new Date(), timeZone).counts,
    });
  });
  app.param("id", (req, res, next, id) => {
    if (!ObjectId.isValid(id))
      return res.status(400).json({ error: "Invalid application ID." });
    req.key = { _id: new ObjectId(id), ownerId: req.ownerId };
    next();
  });
  async function check(req, res, next) {
    const { value, error } = validate(req.body);
    if (error) return res.status(400).json({ error });
    if ("resumeDocumentId" in (req.body || {})) {
      const rawDocId = req.body.resumeDocumentId;
      if (rawDocId === null || rawDocId === "") {
        value.resumeDocumentId = null;
      } else if (typeof rawDocId === "string" && ObjectId.isValid(rawDocId)) {
        const doc = await db.documents.findOne(
          { _id: new ObjectId(rawDocId), ownerId: req.ownerId, type: "resume" },
          { projection: { _id: 1 } },
        );
        if (!doc) return res.status(404).json({ error: "Selected resume version not found." });
        value.resumeDocumentId = doc._id;
      } else {
        return res.status(400).json({ error: "Invalid resume document ID." });
      }
    }
    req.data = value;
    next();
  }
  function missing(res) {
    return res
      .status(404)
      .json({ error: "Application no longer exists. Refresh the page." });
  }
  function conflict(res) {
    return res.status(409).json({ error: "This application changed. Reload the latest version before saving or deleting." });
  }
  async function checkVersion(req, res, next) {
    const current = await collection.findOne(req.key, { projection: { stage: 1, version: 1, company: 1, role: 1, requisitionId: 1, jobUrl: 1 } });
    if (!current) return missing(res);
    const version = req.body?.version;
    if (!Number.isSafeInteger(version) || version < 0 || version >= Number.MAX_SAFE_INTEGER)
      return res.status(400).json({ error: "Supply the current application version." });
    if (version !== (current.version ?? 0)) {
      if (await writes.replay(req, res)) return;
      return conflict(res);
    }
    req.current = current;
    req.previous = current.stage;
    req.version = version;
    // Include the observed version in the write itself, including pre-version records.
    req.key.version = current.version ?? null;
    next();
  }
  function event(req, from, at, version) {
    return { type: from === null ? "created" : "stageChanged", from, to: req.data.stage,
      at, actorId: req.ownerId, version, closedReason: req.data.closedReason };
  }
  app.get(route, async (req, res) => {
    if (Object.keys(req.query).length) return searchApplications(collection, req, res, cache, db);
    const rows = await collection.find({ ownerId: req.ownerId })
      .sort({ updatedAt: -1, _id: -1 }).toArray();
    res.json(rows.map(display));
  });
  app.get(route + "/:id", async (req, res) => {
    const item = await collection.findOne(req.key);
    if (!item) return missing(res);
    res.json(display(item));
  });
  app.post(route + "/check-duplicate", async (req, res) => {
    const { value, error } = validate({ ...req.body, stage: "Applied" });
    if (error) return res.status(400).json({ error });
    let current;
    const id = req.body.excludeId;
    if (id !== undefined) {
      if (typeof id !== "string" || !ObjectId.isValid(id))
        return res.status(400).json({ error: "Invalid application ID." });
      current = await collection.findOne({ _id: new ObjectId(id), ownerId: req.ownerId });
      if (!current) return missing(res);
    }
    res.json({ duplicate: await findDuplicate(collection, req.ownerId, value, current) });
  });
  app.post(route, check, writes.prepare, writes.check, async (req, res) => {
    const now = new Date();
    const record = { ...req.data, ownerId: req.ownerId, createdAt: now, updatedAt: now,
      version: 1, history: [event(req, null, now, 1)] };
    if (req.attempt) record.createRequest = req.attempt;
    try {
      await collection.insertOne(record);
    } catch (err) {
      if (err.code === 11000 && await writes.replay(req, res)) return;
      throw err;
    }
    await safeCacheInvalidate(cache, `user:${String(req.ownerId)}:`);
    await submitted(app,record);
    res.status(201).json(display(record));
  });
  app.put(route + "/:id", check, writes.prepare, checkVersion, writes.check, async (req, res) => {
    const now = new Date();
    const version = req.version + 1;
    const update = { $set: { ...req.data, updatedAt: now, version } };
    if (req.attempt) update.$set.editRequest = req.attempt;
    else update.$unset = { editRequest: "" };
    if (req.previous !== req.data.stage)
      update.$push = { history: event(req, req.previous, now, version) };
    else update.$push = { editTimes: now };
    const item = await collection.findOneAndUpdate(req.key, update, { returnDocument: "after" });
    if (!item) {
      if (await writes.replay(req, res)) return;
      return conflict(res);
    }
    if (req.previous !== req.data.stage) {
      try {
        await notifications.notify({
          ownerId: req.ownerId,
          category: "applicationUpdates",
          applicationId: item._id,
          title: item.company + " moved to " + item.stage,
          body: item.role + " at " + item.company + " changed from " + req.previous + " to " + item.stage + ".",
          lockScreenText: "An application update is waiting in Hirevia AI.",
          link: "/",
          dedupeKey: "app-stage:" + item._id + ":" + item.version,
        });
      } catch {
        // Notification failure must not block saving the application.
      }
    }
    await safeCacheInvalidate(cache, `user:${String(req.ownerId)}:`);
    res.json(display(item));
  });
  app.delete(route + "/:id", checkVersion, async (req, res) => {
    const result = await collection.deleteOne(req.key);
    if (!result.deletedCount) return conflict(res);
    await db.interviews.updateMany({ ownerId: req.ownerId, applicationId: req.key._id, status: { $in: openStatuses } },
      { $set: { status: "Cancelled", updatedAt: new Date(), ...queued(req.user.calendar) }, $inc: { version: 1 } });
    await safeCacheInvalidate(cache, `user:${String(req.ownerId)}:`);
    res.sendStatus(204);
  });
  app.use("/assets", express.static("dist/assets",{immutable:true,maxAge:"1y"}));
  app.use(express.static("dist",{maxAge:0}));
  app.use((req, res) => res.status(404).json({ error: "Route not found." }));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.code === "INVALID_PAGE") return res.status(400).json({error:err.message,code:err.code});
    if (err.code === 50 || err.name === "MongoWaitQueueTimeoutError")
      return res.status(503).json({error:"Database busy. Please retry.",code:"QUERY_TIMEOUT"});
    if (err.status === 413)
      return res.status(413).json({ error: "Request too large." });
    if (err.status === 400)
      return res.status(400).json({ error: "Malformed request." });
    console.error(err.name);
    res
      .status(500)
      .json({ error: "Unable to complete request. Please try again." });
  });
  return app;
}
