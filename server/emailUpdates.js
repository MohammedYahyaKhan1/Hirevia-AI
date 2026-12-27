import { createOnce, activity } from "./tracking.js";
import { instant } from "./interviews.js";
import { queued } from "./calendarSync.js";
import { safeCacheInvalidate } from "./cache.js";
import { submitted } from "./inbox.js";
import { createHash, randomBytes } from "node:crypto";
import { ObjectId } from "mongodb";
import { rateLimit } from "express-rate-limit";
import { decrypt, encrypt } from "./security.js";
import { matchesOrigin } from "./google.js";
import { gmailCallback, isRevokedError } from "./gmailProvider.js";
import { extractApplicationUpdate, matchApplications, sanitizeEmailText } from "./emailParser.js";
import { closedReasons, limits, stages, validate } from "../fields.js";

const random = () => randomBytes(32).toString("base64url");
const sha = (v) => createHash("sha256").update(v).digest("base64url");
const base = "/api/email-updates";
const validStates = ["pending", "applied", "rejected"];

function validDate(value) {
  return value === "" || (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
}

function validateFilters(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Provide scan filters." };
  if (Object.keys(body).some((k) => !["labels", "query"].includes(k)))
    return { error: "Unknown filter field." };
  const labels = body.labels ?? [];
  if (!Array.isArray(labels) || labels.length > 10 || labels.some((l) => typeof l !== "string" || !l.trim() || l.trim().length > 100)) {
    return { error: "Select up to 10 valid Gmail labels." };
  }
  const query = typeof body.query === "string" ? body.query.replace(/[\x00-\x1F\x7F]/g, "").trim() : "";
  if (query.length > 200) return { error: "Search query must be 200 characters or fewer." };
  return { value: { labels: [...new Set(labels.map((l) => l.trim()))], query } };
}

function validateProposedPatch(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Provide fields to update." };
  const allowed = new Set(["company", "role", "stage", "closedReason", "interviewDate", "interviewTime", "deadline", "requisitionId", "suggestedApplicationId"]);
  if (Object.keys(body).some((k) => !allowed.has(k))) return { error: "Unknown review field." };
  const patch = {};
  if ("company" in body) {
    if (typeof body.company !== "string" || body.company.trim().length > limits.company)
      return { error: "Invalid company." };
    patch["extracted.company"] = sanitizeEmailText(body.company, limits.company);
  }
  if ("role" in body) {
    if (typeof body.role !== "string" || body.role.trim().length > limits.role)
      return { error: "Invalid role." };
    patch["extracted.role"] = sanitizeEmailText(body.role, limits.role);
  }
  if ("stage" in body) {
    if (!stages.includes(body.stage)) return { error: "Select a valid stage." };
    patch["extracted.stage"] = body.stage;
  }
  if ("closedReason" in body) {
    if (body.closedReason !== "" && !closedReasons.includes(body.closedReason))
      return { error: "Select a valid closed reason." };
    patch["extracted.closedReason"] = body.closedReason;
  }
  if ("deadline" in body) {
    if (!validDate(body.deadline)) return { error: "Invalid registration deadline." };
    patch["extracted.deadline"] = body.deadline;
  }
  if ("interviewDate" in body) {
    if (!validDate(body.interviewDate)) return { error: "Invalid interview date." };
    patch["extracted.interviewDate"] = body.interviewDate;
  }
  if ("interviewTime" in body) {
    if (body.interviewTime !== "" && (typeof body.interviewTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.interviewTime)))
      return { error: "Invalid interview time." };
    patch["extracted.interviewTime"] = body.interviewTime;
  }
  if ("requisitionId" in body) {
    if (typeof body.requisitionId !== "string" || body.requisitionId.trim().length > limits.requisitionId)
      return { error: "Invalid requisition ID." };
    patch["extracted.requisitionId"] = sanitizeEmailText(body.requisitionId, limits.requisitionId);
  }
  if ("suggestedApplicationId" in body) {
    if (body.suggestedApplicationId === null || body.suggestedApplicationId === "") {
      patch.suggestedApplicationId = null;
    } else if (typeof body.suggestedApplicationId === "string" && ObjectId.isValid(body.suggestedApplicationId)) {
      patch.suggestedApplicationId = new ObjectId(body.suggestedApplicationId);
    } else {
      return { error: "Invalid application selection." };
    }
  }
  return { value: patch };
}

function publicItem(doc) {
  return {
    id: String(doc._id),
    provider: doc.provider,
    state: doc.state,
    extracted: doc.extracted,
    mailMeta: doc.mailMeta,
    matchStatus: doc.matchStatus,
    suggestedApplicationId: doc.suggestedApplicationId ? String(doc.suggestedApplicationId) : null,
    matchCandidates: (doc.matchCandidates || []).map((c) => ({
      applicationId: String(c.applicationId),
      company: c.company,
      role: c.role,
      stage: c.stage,
      version: c.version ?? 0,
      score: c.score,
      reasons: c.reasons,
    })),
    appliedApplicationId: doc.appliedApplicationId ? String(doc.appliedApplicationId) : null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    reviewedAt: doc.reviewedAt || null,
  };
}

export function installEmailUpdates(app, db, provider, { notifications } = {}) {
  const { users, sessions, oauthFlows, applications, emailUpdates } = db;
  const redirect = provider && new URL(provider.redirectUri);
  const cookie = { path: gmailCallback, httpOnly: true, sameSite: "lax", secure: redirect?.protocol === "https:" };
  const limit = rateLimit({ windowMs: 300000, limit: 20, message: { error: "Too many Gmail requests. Try again in five minutes." } });

  async function markExpired(ownerId) {
    await users.updateOne({ _id: ownerId, gmail: { $exists: true } }, { $set: { "gmail.expired": true } });
  }

  async function loadRefresh(user, { ignoreExpired = false } = {}) {
    if (!provider || !user?.gmail?.box || (!ignoreExpired && user.gmail.expired)) return null;
    try {
      return decrypt(provider.key, "gmail:" + user._id, user.gmail.box);
    } catch {
      await markExpired(user._id);
      return null;
    }
  }

  app.get(base, async (req, res) => {
    res.set("Cache-Control","private, no-store");
    const state = req.query.state || "pending";
    if (state !== "all" && !validStates.includes(state))
      return res.status(400).json({ error: "Invalid review state filter." });
    const filter = { ownerId: req.ownerId, ...(state !== "all" && { state }) };
    const [items, pendingCount, appliedCount, rejectedCount, appChoices] = await Promise.all([
      emailUpdates.find(filter).sort({ "mailMeta.receivedAt": -1, _id: -1 }).limit(100).toArray(),
      emailUpdates.countDocuments({ ownerId: req.ownerId, state: "pending" }),
      emailUpdates.countDocuments({ ownerId: req.ownerId, state: "applied" }),
      emailUpdates.countDocuments({ ownerId: req.ownerId, state: "rejected" }),
      applications.find({ ownerId: req.ownerId }, { projection: { company: 1, role: 1, stage: 1, version: 1 } })
        .sort({ updatedAt: -1, _id: -1 }).limit(200).toArray(),
    ]);
    const gmail = req.user.gmail;
    res.json({
      enabled: matchesOrigin(req, redirect),
      configurationError: !provider
        ? "Gmail is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_GMAIL_REDIRECT_URI and a 64-hex-character GMAIL_ENCRYPTION_KEY in the server .env, then restart."
        : !matchesOrigin(req, redirect) ? "Open the app at " + redirect.origin + " to match the configured Gmail callback." : "",
      address: gmail?.address || "",
      connected: Boolean(gmail?.box),
      expired: Boolean(gmail?.expired),
      filters: { labels: gmail?.labels || [], query: gmail?.query || "" },
      lastScanAt: gmail?.lastScanAt || null,
      lastScanCount: gmail?.lastScanCount ?? 0,
      counts: { pending: pendingCount, applied: appliedCount, rejected: rejectedCount },
      applications: appChoices.map((a) => ({
        id: String(a._id),
        company: a.company,
        role: a.role,
        stage: a.stage,
        version: a.version ?? 0,
      })),
      items: items.map(publicItem),
    });
  });

  app.post(base + "/connect", limit, async (req, res) => {
    if (!matchesOrigin(req, redirect) || (req.get("origin") && req.get("origin") !== redirect.origin))
      return res.status(503).json({ error: "Gmail import is not configured for this origin." });
    const state = random(), browser = random(), verifier = random(), nonce = random();
    await oauthFlows.insertOne({
      _id: sha(state),
      browser: sha(browser),
      verifier,
      nonce,
      kind: "gmail",
      userId: req.ownerId,
      sessionId: req.sessionId,
      revision: req.user.gmailRevision ?? null,
      redirectUri: provider.redirectUri,
      expiresAt: new Date(Date.now() + 300000),
    });
    res.cookie("gmailFlow", browser, { ...cookie, maxAge: 300000 });
    res.json({
      url: provider.authorize({ state, nonce, code_challenge: sha(verifier), code_challenge_method: "S256" }),
    });
  });

  app.get(gmailCallback, async (req, res) => {
    res.set("Referrer-Policy", "no-referrer");
    const finish = (result) => res.redirect(303, "/?emailUpdates=" + result);
    const { state, code, error } = req.query;
    const browser = req.cookies.gmailFlow;
    if (!matchesOrigin(req, redirect) || req.originalUrl.split("?")[0] !== gmailCallback ||
        typeof state !== "string" || typeof browser !== "string" || "redirect_uri" in req.query) {
      return finish("invalid");
    }
    const flow = await oauthFlows.findOneAndDelete({
      _id: sha(state),
      browser: sha(browser),
      kind: "gmail",
      redirectUri: provider.redirectUri,
      expiresAt: { $gt: new Date() },
    });
    if (!flow) return finish("invalid");
    res.clearCookie("gmailFlow", cookie);
    if (error === "access_denied") return finish("cancelled");
    if (error || typeof code !== "string" || !code) return finish("invalid");

    let tokens;
    try {
      tokens = await provider.exchange(code, flow.verifier, flow.nonce);
    } catch {
      return finish("invalid");
    }
    const ownerId = flow.userId;
    const session = await sessions.findOne({ _id: flow.sessionId, userId: ownerId, expiresAt: { $gt: new Date() } });
    if (!session || !tokens?.subject || !tokens?.refresh) return finish("invalid");
    const generation = random();
    const gmail = {
      generation,
      box: encrypt(provider.key, "gmail:" + ownerId, tokens.refresh),
      address: tokens.address || "",
      accountHash: sha(tokens.subject),
      labels: [],
      query: "",
      expired: false,
      lastScanAt: null,
      lastScanCount: 0,
    };
    const result = await users.updateOne(
      {
        _id: ownerId,
        role: "student",
        emailVerified: true,
        gmailRevision: flow.revision,
        sessionVersion: session.sessionVersion || { $in: [null, 0] },
      },
      { $set: { gmail, gmailRevision: generation } },
    );
    return finish(result.matchedCount ? "connected" : "invalid");
  });

  app.get(base + "/labels", limit, async (req, res) => {
    const refresh = await loadRefresh(req.user);
    if (!refresh) return res.status(409).json({ error: "Connect or reconnect Gmail first." });
    try {
      const labels = await provider.listLabels(refresh);
      res.json({ labels });
    } catch (err) {
      if (isRevokedError(err)) {
        await markExpired(req.ownerId);
        return res.status(409).json({ error: "Gmail consent was revoked or expired. Reconnect to continue." });
      }
      res.status(502).json({ error: "Unable to load Gmail labels right now." });
    }
  });

  app.put(base + "/filters", async (req, res) => {
    if (!req.user.gmail?.box) return res.status(409).json({ error: "Connect Gmail first." });
    const { value, error } = validateFilters(req.body);
    if (error) return res.status(400).json({ error });
    await users.updateOne(
      { _id: req.ownerId, "gmail.box": { $exists: true } },
      { $set: { "gmail.labels": value.labels, "gmail.query": value.query } },
    );
    res.json({ filters: value });
  });

  app.post(base + "/scan", limit, async (req, res) => {
    const refresh = await loadRefresh(req.user);
    if (!refresh) return res.status(409).json({ error: "Connect or reconnect Gmail first." });
    const labels = req.user.gmail.labels || [];
    const query = req.user.gmail.query || "";
    if (!labels.length && !query) {
      return res.status(400).json({ error: "Select at least one Gmail label or enter a search query before scanning." });
    }

    let messageIds;
    try {
      messageIds = await provider.listMessages(refresh, { labelIds: labels, query, maxResults: 25 });
    } catch (err) {
      if (isRevokedError(err)) {
        await markExpired(req.ownerId);
        return res.status(409).json({ error: "Gmail consent was revoked or expired. Reconnect to continue." });
      }
      return res.status(502).json({ error: "Unable to read Gmail messages right now." });
    }

    const apps = await applications.find(
      { ownerId: req.ownerId },
      { projection: { company: 1, role: 1, stage: 1, requisitionId: 1, version: 1 } },
    ).toArray();

    let failures = 0;
    let created = 0;
    let duplicates = 0;
    for (const messageId of messageIds) {
      const existing = await emailUpdates.findOne(
        { ownerId: req.ownerId, provider: "gmail", providerMessageId: messageId },
        { projection: { _id: 1 } },
      );
      if (existing) {
        duplicates++;
        continue;
      }
      let message;
      try {
        message = await provider.getMessage(refresh, messageId);
      } catch (err) {
        if (isRevokedError(err)) {
          await markExpired(req.ownerId);
          return res.status(409).json({ error: "Gmail consent was revoked or expired during scan." });
        }
        failures++;
        continue;
      }
      const { extracted, mailMeta } = extractApplicationUpdate(message);
      if (!mailMeta.category) continue;
      if (!await users.findOne({_id:req.ownerId,"gmail.generation":req.user.gmail.generation},{projection:{_id:1}}))
        return res.status(409).json({error:"Gmail connection changed. Refresh before syncing again."});
      const match = matchApplications(apps, extracted);
      const now = new Date();
      try {
        await emailUpdates.insertOne({
          _id: new ObjectId(),
          ownerId: req.ownerId,
          provider: "gmail",
          accountHash: req.user.gmail.accountHash,
          providerMessageId: messageId,
          state: "pending",
          extracted,
          mailMeta,
          ...match,
          appliedApplicationId: null,
          createdAt: now,
          updatedAt: now,
          reviewedAt: null,
        });
        created++;
        await notifications?.notify({
          ownerId: req.ownerId, category: "applicationUpdates", title: "New recruitment email",
          body: "A " + mailMeta.category.toLowerCase() + " is waiting for review in Email Updates.",
          link: "/#view=emailUpdates", dedupeKey: "gmail:" + sha(messageId), skipEmail: true,
        }).catch(() => {});
      } catch (err) {
        if (err.code === 11000) duplicates++;
        else throw err;
      }
    }

    await users.updateOne(
      { _id: req.ownerId, "gmail.generation": req.user.gmail.generation },
      { $set: { "gmail.lastScanAt": new Date(), "gmail.lastScanCount": created } },
    );
    res.json({ scanned: messageIds.length, created, duplicates, ...(failures && {failures}) });
  });

  app.get(base + "/:itemId/message", limit, async (req, res) => {
    const refresh = await loadRefresh(req.user);
    if (!refresh) return res.status(409).json({error:"Reconnect Gmail to view the original email."});
    const item = ObjectId.isValid(req.params.itemId) && await emailUpdates.findOne({
      _id: new ObjectId(req.params.itemId), ownerId:req.ownerId, accountHash:req.user.gmail.accountHash,
    });
    if (!item) return res.status(404).json({error:"Email unavailable for this Gmail account."});
    try {
      const message = await provider.getMessage(refresh, item.providerMessageId);
      const { mailMeta } = extractApplicationUpdate(message);
      await emailUpdates.updateOne({_id:item._id,ownerId:req.ownerId},{ $set:{"mailMeta.unread":mailMeta.unread} });
      res.set("Cache-Control","no-store").json({ subject:mailMeta.subjectPreview, sender:mailMeta.sender,
        unread:mailMeta.unread, text:sanitizeEmailText(message.textBody,4000) });
    } catch (e) {
      if (isRevokedError(e)) await markExpired(req.ownerId);
      return res.status(502).json({error:"Unable to open the email. Check Gmail access and reconnect if expired."});
    }
  });

  app.patch(base + "/:itemId", async (req, res) => {
    const id = req.params.itemId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid review item ID." });
    const { value: patch, error } = validateProposedPatch(req.body);
    if (error) return res.status(400).json({ error });
    if (!Object.keys(patch).length) return res.status(400).json({ error: "No changes supplied." });
    if (patch.suggestedApplicationId) {
      const ownedApp = await applications.findOne(
        { _id: patch.suggestedApplicationId, ownerId: req.ownerId },
        { projection: { _id: 1 } },
      );
      if (!ownedApp) return res.status(404).json({ error: "Selected application not found." });
    }
    const updated = await emailUpdates.findOneAndUpdate(
      { _id: new ObjectId(id), ownerId: req.ownerId, state: "pending", confirmation: null },
      { $set: { ...patch, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    if (!updated) return res.status(404).json({ error: "Pending review item not found." });
    res.json(publicItem(updated));
  });

  app.post(base + "/:itemId/confirm", async (req, res) => {
    const id = req.params.itemId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid review item ID." });
    const item = await emailUpdates.findOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!item) return res.status(404).json({ error: "Review item not found." });
    if (item.state !== "pending") return res.status(409).json({ error: "This email update was already reviewed." });

    const action = req.body?.action;
    if (!["update", "create"].includes(action))
      return res.status(400).json({ error: "Choose update or create action." });

    const proposed = req.body?.proposed || item.extracted;
    const now = new Date();
    let applicationId;
    const ownerId = req.ownerId;
    const zone = req.user.profile?.timeZone || req.body.timeZone || "UTC";
    const schedule = req.body.schedule === true;
    const start = schedule && typeof zone === "string" && instant(proposed.interviewDate + "T" + proposed.interviewTime, zone);
    if (schedule && (!start || proposed.stage !== "Interview"))
      return res.status(400).json({ error: "Confirm a valid interview date, time and time zone." });
    const identity = sha(JSON.stringify([action, req.body.applicationId, proposed, schedule, zone]));
    const claim = async () => emailUpdates.findOneAndUpdate({
      _id: item._id, ownerId, state: "pending", $or: [{ confirmation: null }, { confirmation: identity }],
    }, { $set: { confirmation: identity } });
    const conflict = () => res.status(409).json({ error: "Review already claimed. Refresh and check the application." });
    const recovered = item.confirmation === identity && await applications.findOne({ ownerId, emailReviewIds: item._id });
    if (recovered) {
      applicationId = recovered._id;
    } else if (action === "update") {
      const targetId = req.body?.applicationId;
      const version = req.body?.version;
      if (typeof targetId !== "string" || !ObjectId.isValid(targetId))
        return res.status(400).json({ error: "Select an existing application to update." });
      const current = await applications.findOne({ _id: new ObjectId(targetId), ownerId: req.ownerId });
      if (!current) return res.status(404).json({ error: "Application not found." });
      if (!Number.isSafeInteger(version) || version !== (current.version ?? 0)) {
        return res.status(409).json({ error: "Application changed. Refresh and review again before applying." });
      }
      const nextStage = stages.includes(proposed?.stage) ? proposed.stage : current.stage;
      const closedReason = nextStage === "Closed"
        ? (closedReasons.includes(proposed?.closedReason) ? proposed.closedReason : current.closedReason || "")
        : "";
      const { value: validated, error: valError } = validate({
        company: current.company,
        role: current.role,
        stage: nextStage,
        closedReason,
        notes: current.notes || "",
        source: current.source || "",
        jobUrl: current.jobUrl || "",
        requisitionId: proposed?.requisitionId || current.requisitionId || "",
        priority: current.priority || "",
        interviewStatus: nextStage === "Interview" ? (current.interviewStatus || "Scheduled") : (current.interviewStatus || ""),
        tags: current.tags || [],
        appliedDate: current.appliedDate || "",
        deadline: proposed.deadline || current.deadline || "",
        firstResponseDate: current.firstResponseDate || "",
        followUp: current.followUp || "",
        assessmentDate: current.assessmentDate || "",
        offerDeadline: current.offerDeadline || "",
      });
      if (valError) return res.status(400).json({ error: valError });

      const nextVersion = version + 1;
      const update = { $set: { ...validated, updatedAt: now, version: nextVersion } };
      if (current.resumeDocumentId) update.$set.resumeDocumentId = current.resumeDocumentId;
      if (current.stage !== validated.stage) {
        update.$push = {
          history: {
            type: "stageChanged",
            from: current.stage,
            to: validated.stage,
            at: now,
            actorId: req.ownerId,
            version: nextVersion,
            closedReason: validated.closedReason,
          },
        };
      } else {
        update.$push = { editTimes: now };
      }

      if (!await claim()) return conflict();
      update.$addToSet = { emailReviewIds: item._id };
      const saved = await applications.findOneAndUpdate(
        { _id: current._id, ownerId: req.ownerId, version: current.version ?? null },
        update,
        { returnDocument: "after" },
      );
      if (!saved) {
        if (!await applications.findOne({ownerId, emailReviewIds:item._id}))
          await emailUpdates.updateOne({_id:item._id, ownerId, confirmation:identity, state:"pending"}, {$unset:{confirmation:""}});
        return conflict();
      }
      applicationId = saved._id;

      if (current.stage !== saved.stage && notifications) {
        try {
          await notifications.notify({
            ownerId: req.ownerId,
            category: "applicationUpdates",
            applicationId: saved._id,
            title: saved.company + " moved to " + saved.stage,
            body: saved.role + " at " + saved.company + " updated from email review (" + current.stage + " → " + saved.stage + ").",
            lockScreenText: "An application update is waiting in Hirevia AI.",
            link: "/",
            dedupeKey: "app-stage:" + saved._id + ":" + saved.version,
          });
        } catch {
          // Non-blocking notification.
        }
      }
    } else {
      const { value: validated, error: valError } = validate({
        company: proposed?.company || "",
        role: proposed?.role || "",
        stage: stages.includes(proposed?.stage) ? proposed.stage : "Applied",
        closedReason: proposed?.stage === "Closed" ? (proposed?.closedReason || "") : "",
        requisitionId: proposed?.requisitionId || "",
        source: "Email import", deadline: proposed.deadline || "",
      });
      if (valError) return res.status(400).json({ error: valError });
      const record = {
        ...validated,
        ownerId: req.ownerId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        history: [{
          type: "created",
          from: null,
          to: validated.stage,
          at: now,
          actorId: req.ownerId,
          version: 1,
          closedReason: validated.closedReason,
        }],
      };
      if (!await claim()) return conflict();
      const saved = await createOnce(applications, { ...record, emailReviewIds: [item._id] },
        ["gmail", item.accountHash, item.providerMessageId]);
      await submitted(app,saved);
      applicationId = saved._id;
    }

    if (schedule) {
      const round = await createOnce(db.interviews, { ownerId, applicationId, emailUpdateId:item._id,
        start, end:new Date(+start + 3600000), timeZone:zone, round:"Interview", mode:"", status:"Scheduled",
        version:1, createdAt:now, updatedAt:now, ...queued(req.user.calendar) }, ["round",applicationId,"Interview",start]);
      await activity(app,db,ownerId,applicationId,"round:"+round._id+":1","Scheduled from reviewed invitation","Interview");
      await notifications?.notify({ownerId, applicationId, category:"interviews", title:"Interview scheduled",
        body:"Reviewed invitation added to the calendar.", link:"/#view=interviews", dedupeKey:"interview:"+round._id+":1"}).catch(()=>{});
    }
    await safeCacheInvalidate(app.locals.cache,"user:"+ownerId+":");
    const reviewed = await emailUpdates.findOneAndUpdate(
      { _id: item._id, ownerId: req.ownerId, state: "pending" },
      {
        $set: {
          state: "applied",
          appliedApplicationId: applicationId,
          reviewedAt: now,
          updatedAt: now,
          // Minimize retained mail content after applying.
          "mailMeta.snippet": "",
        },
      },
      { returnDocument: "after" },
    );
    if (!reviewed) return conflict();
    await db.notifications.updateOne({ownerId,dedupeKey:"gmail:"+sha(item.providerMessageId)},{$set:{applicationId:String(applicationId),readAt:now}});
    res.json({ item: publicItem(reviewed), applicationId: String(applicationId) });
  });

  app.post(base + "/:itemId/reject", async (req, res) => {
    const id = req.params.itemId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid review item ID." });
    const now = new Date();
    const updated = await emailUpdates.findOneAndUpdate(
      { _id: new ObjectId(id), ownerId: req.ownerId, state: "pending", confirmation: null },
      {
        $set: {
          state: "rejected",
          reviewedAt: now,
          updatedAt: now,
          // Minimize retained mail content on rejection while keeping message ID for deduplication.
          "mailMeta.snippet": "",
          "mailMeta.subjectPreview": "",
        },
      },
      { returnDocument: "after" },
    );
    if (!updated) return res.status(404).json({ error: "Pending review item not found." });
    res.json(publicItem(updated));
  });

  app.post(base + "/disconnect", async (req, res) => {
    const purge = req.body?.purge === true;
    const refresh = await loadRefresh(req.user, { ignoreExpired: true });
    const result = await users.updateOne(
      { _id: req.ownerId, gmailRevision: req.user.gmailRevision ?? null },
      { $unset: { gmail: "" }, $set: { gmailRevision: random() } },
    );
    if (!result.matchedCount) return res.status(409).json({ error: "Connection changed. Refresh and retry." });
    const revoked = !!refresh && await provider.revoke(refresh) !== false;
    let purged = 0;
    if (purge) {
      purged = (await emailUpdates.deleteMany({ ownerId: req.ownerId })).deletedCount;
    }
    res.json({ disconnected: true, purged, revoked });
  });

  app.delete(base + "/purge", async (req, res) => {
    const result = await emailUpdates.deleteMany({ ownerId: req.ownerId });
    res.json({ purged: result.deletedCount });
  });
}
