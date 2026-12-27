import { searchPattern, invalidPage } from "./pagination.js";
import { installInbox, checkDeadlines } from "./inbox.js";
import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { rateLimit } from "express-rate-limit";
import { deviceLabel } from "./security.js";

export const CATEGORIES = ["applicationUpdates", "interviews", "reminders", "goals"];

export const LOCK_SCREEN_MESSAGES = {
  applicationUpdates: "An application update is waiting in Hirevia AI.",
  interviews: "An interview update is waiting in Hirevia AI.",
  reminders: "You have a reminder waiting in Hirevia AI.",
  goals: "A goal update is waiting in Hirevia AI.",
};

export const DEFAULT_CATEGORY_PREFS = {
  applicationUpdates: { inApp: true, email: false, push: false },
  interviews: { inApp: true, email: false, push: false },
  reminders: { inApp: true, email: true, push: false },
  goals: { inApp: true, email: false, push: false },
};

const sha256 = value => createHash("sha256").update(value).digest("hex");

function safeLink(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return "/";
  return value.slice(0, 300);
}

function scrubLockScreenText(category, text) {
  const fallback = LOCK_SCREEN_MESSAGES[category] || "You have a new notification in Hirevia AI.";
  if (typeof text !== "string" || !text.trim()) return fallback;
  return text.trim().slice(0, 120);
}

export function resolveNotificationSettings(user) {
  const stored = user?.notificationSettings || {};
  const profileEmail = user?.profile?.notificationPreferences?.email;
  const emailEnabled = (profileEmail ?? true) && (stored.emailEnabled ?? true);
  const pushEnabled = stored.pushEnabled === true;
  const categories = {};
  for (const cat of CATEGORIES) {
    const defaults = DEFAULT_CATEGORY_PREFS[cat];
    const current = stored.categories?.[cat] || {};
    categories[cat] = {
      inApp: typeof current.inApp === "boolean" ? current.inApp : defaults.inApp,
      email: typeof current.email === "boolean" ? current.email : defaults.email,
      push: typeof current.push === "boolean" ? current.push : defaults.push,
    };
  }
  return { emailEnabled, pushEnabled, categories };
}

function validateNotificationSettings(body) {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { error: "Enter notification preferences." };
  const topKeys = Object.keys(body);
  if (topKeys.some(key => !["emailEnabled", "pushEnabled", "categories"].includes(key)))
    return { error: "Unknown notification preference field." };
  if (typeof body.emailEnabled !== "boolean" || typeof body.pushEnabled !== "boolean")
    return { error: "Email and push toggles must be true or false." };
  if (!body.categories || typeof body.categories !== "object" || Array.isArray(body.categories))
    return { error: "Provide category notification preferences." };
  const catKeys = Object.keys(body.categories);
  if (catKeys.some(key => !CATEGORIES.includes(key)) || CATEGORIES.some(key => !(key in body.categories)))
    return { error: "Provide preferences for all notification categories." };
  const categories = {};
  for (const cat of CATEGORIES) {
    const entry = body.categories[cat];
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      return { error: "Invalid category preference." };
    const fields = Object.keys(entry);
    if (fields.some(k => !["inApp", "email", "push"].includes(k)) ||
        ["inApp", "email", "push"].some(k => typeof entry[k] !== "boolean"))
      return { error: "Channel preferences must be true or false." };
    categories[cat] = { inApp: entry.inApp, email: entry.email, push: entry.push };
  }
  return { value: { emailEnabled: body.emailEnabled, pushEnabled: body.pushEnabled, categories } };
}

function validatePushSubscription(body) {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { error: "Invalid push subscription." };
  const allowed = ["endpoint", "keys"];
  if (Object.keys(body).some(k => !allowed.includes(k)))
    return { error: "Unexpected push subscription field." };
  const { endpoint, keys } = body;
  if (typeof endpoint !== "string" || endpoint.length < 10 || endpoint.length > 2048 || /[\s\\\x00-\x1f]/.test(endpoint))
    return { error: "Enter a valid push endpoint URL." };
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return { error: "Enter a valid push endpoint URL." };
  }
  if (url.protocol !== "https:" || url.username || url.password)
    return { error: "Push endpoint must use HTTPS without credentials." };
  if (!keys || typeof keys !== "object" || Array.isArray(keys))
    return { error: "Invalid push encryption keys." };
  if (Object.keys(keys).some(k => !["p256dh", "auth"].includes(k)))
    return { error: "Unexpected push key field." };
  const base64url = value => typeof value === "string" && /^[A-Za-z0-9_-]+={0,2}$/.test(value);
  if (!base64url(keys.p256dh) || keys.p256dh.length < 16 || keys.p256dh.length > 200 ||
      !base64url(keys.auth) || keys.auth.length < 8 || keys.auth.length > 100)
    return { error: "Invalid push encryption keys." };
  return { value: { endpoint: url.href, keys: { p256dh: keys.p256dh, auth: keys.auth } } };
}

function publicNotification(doc) {
  return {
    id: String(doc._id),
    seq: doc.seq,
    applicationId: doc.applicationId, driveId: doc.driveId, offerId: doc.offerId, decision: doc.decision,
    demo: !!doc.demo, sample: doc.sample, action:doc.action,
    starred: !!doc.starred, archived: !!doc.archived,
    important: !!doc.important || doc.category === "interviews",
    category: doc.category,
    title: doc.title,
    body: doc.body,
    link: doc.link || "/",
    readAt: doc.readAt || null,
    createdAt: doc.createdAt,
    channels: doc.channels || null,
  };
}

function publicSubscription(doc) {
  return {
    id: String(doc._id),
    userAgent: doc.userAgent || "Unknown device",
    createdAt: doc.createdAt,
    lastUsedAt: doc.lastUsedAt || null,
    lastError: doc.lastError || null,
  };
}

function parseNonNegativeInt(raw, fallback, max) {
  if (raw === undefined || raw === "") return fallback;
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0 || num > max) return null;
  return num;
}

export function createNotificationService(db, { mailbox, push, getIO = () => null, env = process.env } = {}) {
  const { users, notifications, pushSubscriptions } = db;
  const emailSystemDisabled = () =>
    String(env.EMAIL_ENABLED ?? "").toLowerCase() === "false" || !mailbox || mailbox.disabled === true;

  function emit(ownerId, event, payload) {
    const io = getIO();
    if (io) io.to("user:" + String(ownerId)).emit(event, payload);
  }

  async function unreadCount(ownerId) {
    return notifications.countDocuments({ ownerId, hidden: { $ne: true }, archived: { $ne:true }, readAt: null });
  }

  async function latestSeq(ownerId) {
    const doc = await notifications.findOne(
      { ownerId, hidden: { $ne: true } },
      { sort: { seq: -1 }, projection: { seq: 1 } },
    );
    return doc?.seq ?? 0;
  }

  async function list(ownerId, { limit = 20, beforeSeq, afterSeq, unreadOnly = false, category, q, view } = {}) {
    const filter = { ownerId, hidden: { $ne: true } };
    if (unreadOnly) Object.assign(filter, {readAt:null,archived:{$ne:true}});
    if (category && CATEGORIES.includes(category)) filter.category = category;

    if(view) {
      if(!["All","Unread","Important","Starred","Archived"].includes(view)) invalidPage("Invalid inbox view.");
      filter.archived=view==="Archived"?true:{$ne:true};
      if(view==="Unread") filter.readAt=null;
      if(view==="Important") filter.$or=[{important:true},{category:"interviews"}];
      if(view==="Starred") filter.starred=true;
    }
    if(q!==undefined) {
      const pattern=searchPattern(q);
      if(q.trim()) {
        const labels={applicationUpdates:"Application updates",interviews:"Interviews",reminders:"Reminders",goals:"Goals"};
        const matches=Object.keys(labels).filter(k=>pattern.test(labels[k]));
        filter.$and=[{$or:[{title:pattern},{body:pattern},{action:pattern},{category:{$in:matches}},...(pattern.test("demo")?[{demo:true}]:[])]}];
      }
    }
    const newer = afterSeq != null;
    if (newer) filter.seq = { $gt: afterSeq };
    else if (beforeSeq != null) filter.seq = { $lt: beforeSeq };
    const first = !newer && beforeSeq == null && !category && !view && !q && !unreadOnly;
    const [rows, unread, last] = await Promise.all([
      notifications.find(filter,{projection:{channels:0,dedupeKey:0,lockScreenText:0,ownerId:0}})
        .sort({seq:newer?1:-1}).limit(limit+1).toArray(),
      unreadCount(ownerId), first ? null : latestSeq(ownerId),
    ]);
    const items = rows.slice(0,limit).map(publicNotification);
    const hasMore = rows.length > limit;
    return { items, unreadCount: unread, latestSeq: last ?? rows[0]?.seq ?? 0, hasMore, nextSeq: hasMore ? items.at(-1)?.seq : null, demoEnabled: env.NODE_ENV === "development" };
  }

  async function markRead(ownerId, id) {
    if (!ObjectId.isValid(id)) return { status: 400, error: "Invalid notification ID." };
    const now = new Date();
    const doc = await notifications.findOneAndUpdate(
      { _id: new ObjectId(id), ownerId, hidden: { $ne: true } },
      [{ $set: { readAt: { $ifNull: ["$readAt", now] } } }],
      { returnDocument: "after" },
    );
    if (!doc) return { status: 404, error: "Notification not found." };
    const count = await unreadCount(ownerId);
    const pub = publicNotification(doc);
    emit(ownerId, "notification:read", { id: pub.id, readAt: pub.readAt, unreadCount: count });
    return { status: 200, notification: pub, unreadCount: count };
  }

  async function markAllRead(ownerId) {
    const now = new Date();
    const result = await notifications.updateMany(
      { ownerId, hidden: { $ne: true }, readAt: null },
      { $set: { readAt: now } },
    );
    emit(ownerId, "notification:read-all", { readAt: now, unreadCount: 0 });
    return { updated: result.modifiedCount, unreadCount: 0 };
  }

  async function remove(ownerId, id) {
    if (!ObjectId.isValid(id)) return { status: 400, error: "Invalid notification ID." };
    // Retain only an invisible key so the next deadline check cannot recreate dismissed alerts.
    const result = await notifications.updateOne({ _id: new ObjectId(id), ownerId, hidden: { $ne: true } },
      { $set:{ hidden:true }, $unset:{ body:"", title:"", sample:"", link:"", action:"" } });
    if (!result.matchedCount) return { status: 404, error: "Notification not found." };
    const count = await unreadCount(ownerId);
    emit(ownerId, "notification:deleted", { id: String(id), unreadCount: count });
    return { status: 204, unreadCount: count };
  }

  async function notify({
    ownerId,
    category,
    title,
    body,
    lockScreenText,
    link = "/",
    dedupeKey,
    emailSubject,
    applicationId, driveId, offerId, decision,
    skipEmail = false, skipPush = false, important = false,
  }) {
    if (!ownerId || !CATEGORIES.includes(category)) return { skipped: true, reason: "invalid" };
    const id = ownerId instanceof ObjectId ? ownerId : new ObjectId(String(ownerId));
    const user = await users.findOne(
      { _id: id },
      { projection: { email: 1, role: 1, emailVerified: 1, "profile.notificationPreferences": 1, notificationSettings: 1 } },
    );
    if (!user || user.role !== "student" || user.emailVerified !== true) {
      return { skipped: true, reason: "ineligible" };
    }

    const cleanKey = typeof dedupeKey === "string" && dedupeKey.trim() ? dedupeKey.trim().slice(0, 200) : null;
    if (cleanKey) {
      const existing = await notifications.findOne({ ownerId: id, dedupeKey: cleanKey });
      if (existing) return { duplicate: true, notification: existing.hidden ? null : publicNotification(existing) };
    }

    const settings = resolveNotificationSettings(user);
    const catPrefs = settings.categories[category];
    const hidden = !catPrefs.inApp;
    const now = new Date();
    const cleanTitle = String(title || "Hirevia AI update").trim().slice(0, 120);
    const cleanBody = String(body || "").trim().slice(0, 500);
    const safeText = scrubLockScreenText(category, lockScreenText);
    const cleanLink = safeLink(link);

    const updatedUser = await users.findOneAndUpdate(
      { _id: id },
      { $inc: { notificationSeq: 1 } },
      { returnDocument: "after", projection: { notificationSeq: 1 } },
    );
    const seq = updatedUser?.notificationSeq ?? 1;

    const record = {
      _id: new ObjectId(),
      ownerId: id,
      seq,
      category,
      title: cleanTitle, important,
      ...(driveId && { driveId: String(driveId) }),
      ...(decision && { decision }),
      ...(offerId && { offerId: String(offerId) }),
      ...(applicationId && { applicationId: String(applicationId) }),
      body: cleanBody,
      lockScreenText: safeText,
      link: cleanLink,
      ...(cleanKey ? { dedupeKey: cleanKey } : {}),
      hidden,
      readAt: hidden ? now : null,
      createdAt: now,
      channels: {
        inApp: !hidden,
        email: "skipped",
        push: { sent: 0, failed: 0, removed: 0, skipped: true },
      },
    };

    try {
      await notifications.insertOne(record);
    } catch (err) {
      if (err.code === 11000 && cleanKey) {
        const existing = await notifications.findOne({ ownerId: id, dedupeKey: cleanKey });
        return { duplicate: true, notification: existing?.hidden ? null : (existing ? publicNotification(existing) : null) };
      }
      throw err;
    }

    // Email delivery (never fails notification creation)
    let emailStatus = "skipped";
    if (skipEmail) {
      emailStatus = "skipped";
    } else if (emailSystemDisabled() || !settings.emailEnabled || !catPrefs.email) {
      emailStatus = "disabled";
    } else {
      try {
        const result = await mailbox.send({
          purpose: "notification",
          to: user.email,
          subject: (emailSubject || "Hirevia AI: " + cleanTitle).slice(0, 150),
          text: cleanBody,
          messageId: "<notif-" + record._id + "@shortlane.local>",
        });
        emailStatus = result?.skipped ? "disabled" : "sent";
      } catch {
        emailStatus = "failed";
      }
    }

    // Web Push delivery (opt-in only, scrubbed lock-screen payload)
    const pushResult = { sent: 0, failed: 0, removed: 0, skipped: true };
    if (!skipPush && push?.configured && settings.pushEnabled && catPrefs.push) {
      const subs = await pushSubscriptions.find({ ownerId: id }).toArray();
      if (subs.length) {
        pushResult.skipped = false;
        const pushPayload = {
          title: "Hirevia AI",
          body: safeText,
          tag: String(record._id),
          data: { url: cleanLink, id: String(record._id), category },
        };
        for (const sub of subs) {
          const outcome = await push.send(sub, pushPayload);
          if (outcome?.ok) {
            pushResult.sent++;
            await pushSubscriptions.updateOne(
              { _id: sub._id, ownerId: id },
              { $set: { lastUsedAt: new Date(), lastError: null } },
            );
          } else if (outcome?.revoked) {
            pushResult.removed++;
            await pushSubscriptions.deleteOne({ _id: sub._id, ownerId: id });
          } else if (!outcome?.skipped) {
            pushResult.failed++;
            await pushSubscriptions.updateOne(
              { _id: sub._id, ownerId: id },
              { $set: { lastError: "Delivery failed" } },
            );
          }
        }
      }
    }

    const channels = { inApp: !hidden, email: emailStatus, push: pushResult };
    record.channels = channels;
    await notifications.updateOne({ _id: record._id, ownerId: id }, { $set: { channels } });

    if (!hidden) {
      const count = await unreadCount(id);
      const pub = publicNotification(record);
      emit(id, "notification:new", { notification: pub, unreadCount: count });
      return { duplicate: false, notification: pub, unreadCount: count, channels };
    }
    return { duplicate: false, notification: null, channels };
  }

  return {
    notify, emit, publicNotification, demoEnabled: env.NODE_ENV === "development",
    list,
    unreadCount,
    latestSeq,
    markRead,
    markAllRead,
    remove,
    emailConfigured: () => !emailSystemDisabled(),
    pushConfigured: () => Boolean(push?.configured),
    pushPublicKey: () => (push?.configured ? push.publicKey : null),
  };
}

export function installNotifications(app, db, service) {
  const { users, pushSubscriptions } = db;
  const base = "/api/notifications";
  const testLimit = rateLimit({
    windowMs: 60000,
    limit: 5,
    message: { error: "Too many test notifications. Wait a minute and try again." },
  });

  installInbox(app, db, service);
  app.post(base + "/check", rateLimit({ windowMs:60000, limit:30 }), async (req,res) => {
    await checkDeadlines(db,service,req.user);
    res.sendStatus(204);
  });

  app.get(base, async (req, res) => {
    const limit = parseNonNegativeInt(req.query.limit, 20, 100);
    if (limit === null || limit < 1)
      return res.status(400).json({ error: "Limit must be a whole number from 1 to 100." });
    const beforeSeq = req.query.beforeSeq !== undefined ? parseNonNegativeInt(req.query.beforeSeq, null, Number.MAX_SAFE_INTEGER) : undefined;
    const afterSeq = req.query.afterSeq !== undefined ? parseNonNegativeInt(req.query.afterSeq, null, Number.MAX_SAFE_INTEGER) : undefined;
    if (beforeSeq === null || afterSeq === null)
      return res.status(400).json({ error: "Invalid sequence cursor." });
    if (beforeSeq !== undefined && afterSeq !== undefined)
      return res.status(400).json({ error: "Use either beforeSeq or afterSeq, not both." });
    const category = req.query.category;
    if (category !== undefined && category !== "" && !CATEGORIES.includes(category))
      return res.status(400).json({ error: "Invalid notification category." });
    const unreadOnly = req.query.unread === "1" || req.query.unread === "true";
    res.json(await service.list(req.ownerId, { limit, beforeSeq, afterSeq, unreadOnly, category, q:req.query.q, view:req.query.view }));
  });

  app.get(base + "/unread-count", async (req, res) => {
    const [unreadCount, latestSeq] = await Promise.all([
      service.unreadCount(req.ownerId),
      service.latestSeq(req.ownerId),
    ]);
    res.json({ unreadCount, latestSeq });
  });

  app.post(base + "/read-all", async (req, res) => {
    res.json(await service.markAllRead(req.ownerId));
  });

  app.post(base + "/:notifId/read", async (req, res) => {
    const result = await service.markRead(req.ownerId, req.params.notifId);
    if (result.status !== 200) return res.status(result.status).json({ error: result.error });
    res.json({ notification: result.notification, unreadCount: result.unreadCount });
  });

  app.delete(base + "/:notifId", async (req, res) => {
    const result = await service.remove(req.ownerId, req.params.notifId);
    if (result.status !== 204) return res.status(result.status).json({ error: result.error });
    res.sendStatus(204);
  });

  app.get(base + "/preferences", async (req, res) => {
    const subs = await pushSubscriptions.find({ ownerId: req.ownerId }).sort({ createdAt: -1 }).toArray();
    res.json({
      preferences: resolveNotificationSettings(req.user),
      push: {
        configured: service.pushConfigured(),
        publicKey: service.pushPublicKey(),
      },
      email: {
        configured: service.emailConfigured(),
      },
      subscriptions: subs.map(publicSubscription),
    });
  });

  app.put(base + "/preferences", async (req, res) => {
    const { value, error } = validateNotificationSettings(req.body);
    if (error) return res.status(400).json({ error });
    const updated = await users.findOneAndUpdate(
      { _id: req.ownerId, role: "student", emailVerified: true },
      {
        $set: {
          notificationSettings: value,
          "profile.notificationPreferences.email": value.emailEnabled,
        },
      },
      { returnDocument: "after" },
    );
    if (!updated) return res.status(403).json({ error: "Student account required." });
    res.json({ preferences: resolveNotificationSettings(updated) });
  });

  app.get(base + "/push/config", (req, res) => {
    res.json({ configured: service.pushConfigured(), publicKey: service.pushPublicKey() });
  });

  app.post(base + "/push/subscribe", async (req, res) => {
    if (!service.pushConfigured())
      return res.status(503).json({ error: "Web Push is not configured on this server." });
    const { value, error } = validatePushSubscription(req.body);
    if (error) return res.status(400).json({ error });
    const endpointHash = sha256(value.endpoint);
    const now = new Date();
    const doc = await pushSubscriptions.findOneAndUpdate(
      { endpointHash },
      {
        $set: {
          ownerId: req.ownerId,
          endpointHash,
          endpoint: value.endpoint,
          keys: value.keys,
          userAgent: deviceLabel(req),
          lastError: null,
        },
        $setOnInsert: { createdAt: now, lastUsedAt: null },
      },
      { upsert: true, returnDocument: "after" },
    );
    res.status(201).json(publicSubscription(doc));
  });

  app.post(base + "/push/unsubscribe", async (req, res) => {
    const endpoint = req.body?.endpoint;
    if (typeof endpoint !== "string" || !endpoint || endpoint.length > 2048)
      return res.status(400).json({ error: "Provide a valid subscription endpoint." });
    await pushSubscriptions.deleteOne({ ownerId: req.ownerId, endpointHash: sha256(endpoint) });
    res.sendStatus(204);
  });

  app.delete(base + "/push/subscriptions/:subId", async (req, res) => {
    const id = req.params.subId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid subscription ID." });
    const result = await pushSubscriptions.deleteOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!result.deletedCount) return res.status(404).json({ error: "Subscription not found." });
    res.sendStatus(204);
  });

  app.post(base + "/test", testLimit, async (req, res) => {
    const result = await service.notify({
      ownerId: req.ownerId,
      category: "reminders",
      title: "Test notification",
      body: "Your real-time notification channel is working.",
      lockScreenText: "You have a test notification in Hirevia AI.",
      link: "/",
      emailSubject: "Hirevia AI test notification",
    });
    res.status(201).json(result);
  });
}
