import { ObjectId } from "mongodb";

const MAX_TEXT = 2000;
const CLIENT_MSG_ID_RE = /^[a-zA-Z0-9._:-]{6,100}$/;

export function cleanPlainText(raw) {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim();
}

function publicMessage(doc) {
  return {
    id: String(doc._id),
    conversationId: String(doc.conversationId),
    seq: doc.seq,
    senderId: String(doc.senderId),
    senderEmail: doc.senderEmail || "",
    senderRole: doc.senderRole || "student",
    clientMessageId: doc.clientMessageId,
    text: doc.text, // Strictly plain text
    reportCount: doc.reportCount || 0,
    createdAt: doc.createdAt,
  };
}

function publicConversation(doc, viewerId, emailMap = new Map(), driveMap = new Map()) {
  const viewerKey = String(viewerId);
  const readSeq = doc.readSeqByUser?.[viewerKey] ?? 0;
  const unreadCount = Math.max(0, (doc.lastSeq || 0) - readSeq);
  const drive = driveMap.get(String(doc.driveId));
  return {
    id: String(doc._id),
    institutionId: String(doc.institutionId),
    driveId: String(doc.driveId),
    driveLabel: drive ? `${drive.companyName} — ${drive.role}` : "",
    title: doc.title || "",
    participants: (doc.participantIds || []).map((pid) => ({
      id: String(pid),
      email: emailMap.get(String(pid)) || "",
    })),
    lastSeq: doc.lastSeq || 0,
    lastMessageAt: doc.lastMessageAt || null,
    lastMessagePreview: doc.lastMessagePreview || "",
    unreadCount,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function createChatService(db, { getSockets = () => null } = {}) {
  const { users, memberships, campusDrives, chatConversations, chatMessages, campusAuditLogs } = db;

  async function activeInstitutionRole(userId, institutionId) {
    const officer = await memberships.findOne({
      userId,
      institutionId,
      role: "officer",
      status: "active",
    });
    if (officer) return "officer";
    const student = await memberships.findOne({
      userId,
      institutionId,
      role: "student",
      status: "active",
    });
    if (student) return "student";
    return null;
  }

  async function verifyAccess(userId, conversationId) {
    if (!ObjectId.isValid(conversationId)) return { error: "Invalid conversation ID.", status: 400 };
    const user = await users.findOne({ _id: userId }, { projection: { email: 1, emailVerified: 1 } });
    if (!user || user.emailVerified !== true) return { error: "Verify your email to continue.", status: 403 };

    const conv = await chatConversations.findOne({ _id: new ObjectId(conversationId) });
    if (!conv) return { error: "Conversation not found.", status: 404 };

    const isParticipant = (conv.participantIds || []).some((pid) => pid.equals(userId));
    if (!isParticipant) return { error: "You are not a participant in this conversation.", status: 403 };

    const role = await activeInstitutionRole(userId, conv.institutionId);
    if (!role) return { error: "Your institution membership is not active.", status: 403 };

    return { conversation: conv, user, role };
  }

  async function listMessages(userId, conversationId, { limit = 30, beforeSeq = null, afterSeq = null } = {}) {
    const access = await verifyAccess(userId, conversationId);
    if (access.error) return access;
    const { conversation } = access;
    const capped = Math.min(Math.max(Number(limit) || 30, 1), 100);
    const filter = { conversationId: conversation._id };
    if (Number.isInteger(beforeSeq) && beforeSeq > 0) {
      filter.seq = { $lt: beforeSeq };
    } else if (Number.isInteger(afterSeq) && afterSeq >= 0) {
      filter.seq = { $gt: afterSeq };
    }

    const isCatchUp = Number.isInteger(afterSeq) && afterSeq >= 0;
    const docs = await chatMessages
      .find(filter)
      .sort({ seq: isCatchUp ? 1 : -1 })
      .limit(capped + 1)
      .toArray();
    const hasMore = docs.length > capped;
    const sliced = hasMore ? docs.slice(0, capped) : docs;
    const ordered = isCatchUp ? sliced : sliced.reverse();
    const readSeq = conversation.readSeqByUser?.[String(userId)] ?? 0;

    return {
      conversationId: String(conversation._id),
      items: ordered.map(publicMessage),
      hasMore,
      lastSeq: conversation.lastSeq || 0,
      unreadCount: Math.max(0, (conversation.lastSeq || 0) - readSeq),
    };
  }

  async function sendMessage(userId, conversationId, { text: rawText, clientMessageId }) {
    const access = await verifyAccess(userId, conversationId);
    if (access.error) return access;
    const { conversation, user, role } = access;

    const text = cleanPlainText(rawText);
    if (!text || text.length > MAX_TEXT) {
      return { error: `Message must be 1 to ${MAX_TEXT} characters.`, status: 400 };
    }
    if (typeof clientMessageId !== "string" || !CLIENT_MSG_ID_RE.test(clientMessageId)) {
      return { error: "Provide a valid clientMessageId (6–100 alphanumeric/._:- characters).", status: 400 };
    }

    // Check duplicate before incrementing conversation seq.
    const existing = await chatMessages.findOne({
      conversationId: conversation._id,
      senderId: userId,
      clientMessageId,
    });
    if (existing) {
      return { duplicate: true, message: publicMessage(existing) };
    }

    const now = new Date();
    const updatedConv = await chatConversations.findOneAndUpdate(
      { _id: conversation._id, participantIds: userId },
      {
        $inc: { lastSeq: 1 },
        $set: {
          lastMessageAt: now,
          lastMessagePreview: text.slice(0, 120),
          updatedAt: now,
        },
      },
      { returnDocument: "after" },
    );
    if (!updatedConv) {
      return { error: "You are no longer a participant in this conversation.", status: 403 };
    }

    const seq = updatedConv.lastSeq;
    // Sender has automatically read up to their own message.
    await chatConversations.updateOne(
      { _id: conversation._id },
      { $max: { [`readSeqByUser.${String(userId)}`]: seq } },
    );

    const record = {
      _id: new ObjectId(),
      conversationId: conversation._id,
      institutionId: conversation.institutionId,
      driveId: conversation.driveId,
      seq,
      senderId: userId,
      senderEmail: user.email,
      senderRole: role,
      clientMessageId,
      text,
      reports: [],
      reportCount: 0,
      createdAt: now,
    };

    try {
      await chatMessages.insertOne(record);
    } catch (err) {
      if (err.code === 11000) {
        const dupe = await chatMessages.findOne({
          conversationId: conversation._id,
          senderId: userId,
          clientMessageId,
        });
        if (dupe) return { duplicate: true, message: publicMessage(dupe) };
      }
      throw err;
    }

    const dto = publicMessage(record);
    const sockets = getSockets?.();
    if (sockets?.io) {
      sockets.io.to("chat:" + String(conversation._id)).emit("chat:message", dto);
      for (const pid of updatedConv.participantIds || []) {
        sockets.io.to("user:" + String(pid)).emit("chat:unread", {
          conversationId: String(conversation._id),
          lastSeq: seq,
          senderId: String(userId),
          preview: text.slice(0, 120),
        });
      }
    }

    return { duplicate: false, message: dto };
  }

  async function markRead(userId, conversationId, rawSeq) {
    const access = await verifyAccess(userId, conversationId);
    if (access.error) return access;
    const { conversation } = access;
    const targetSeq = Number.isInteger(rawSeq) && rawSeq >= 0
      ? Math.min(rawSeq, conversation.lastSeq || 0)
      : (conversation.lastSeq || 0);
    const updated = await chatConversations.findOneAndUpdate(
      { _id: conversation._id },
      { $max: { [`readSeqByUser.${String(userId)}`]: targetSeq } },
      { returnDocument: "after" },
    );
    const readSeq = updated.readSeqByUser?.[String(userId)] ?? 0;
    return {
      conversationId: String(conversation._id),
      readSeq,
      unreadCount: Math.max(0, (updated.lastSeq || 0) - readSeq),
    };
  }

  async function createAudit(actorId, actorEmail, actorRole, action, targetType, targetId, institutionId, details = {}) {
    await campusAuditLogs.insertOne({
      _id: new ObjectId(),
      actorId,
      actorEmail,
      actorRole,
      action,
      targetType,
      targetId: String(targetId),
      institutionId,
      details,
      createdAt: new Date(),
    });
  }

  return {
    verifyAccess,
    listMessages,
    sendMessage,
    markRead,
    activeInstitutionRole,
    createAudit,
  };
}

export function installChat(app, db, chatService, { authenticate, getSockets = () => null }) {
  const { users, memberships, campusDrives, chatConversations, chatMessages } = db;

  function requireVerified(req, res, next) {
    if (req.user?.emailVerified !== true) {
      return res.status(403).json({ error: "Verify your email to continue." });
    }
    next();
  }

  app.use("/api/chat", authenticate, requireVerified);

  app.get("/api/chat/conversations", async (req, res) => {
    const filter = { participantIds: req.ownerId };
    if (typeof req.query.driveId === "string" && ObjectId.isValid(req.query.driveId)) {
      filter.driveId = new ObjectId(req.query.driveId);
    }
    const rows = await chatConversations.find(filter).sort({ updatedAt: -1 }).limit(100).toArray();
    // Filter out any conversations whose institution membership has been revoked.
    const activeMems = await memberships
      .find({ userId: req.ownerId, status: "active" }, { projection: { institutionId: 1 } })
      .toArray();
    const activeInstSet = new Set(activeMems.filter((m) => m.institutionId).map((m) => String(m.institutionId)));
    const visible = rows.filter((c) => activeInstSet.has(String(c.institutionId)));

    const allPids = [...new Set(visible.flatMap((c) => (c.participantIds || []).map(String)))].map((s) => new ObjectId(s));
    const allDriveIds = [...new Set(visible.map((c) => String(c.driveId)))].map((s) => new ObjectId(s));
    const [userDocs, driveDocs] = await Promise.all([
      allPids.length ? users.find({ _id: { $in: allPids } }, { projection: { email: 1 } }).toArray() : [],
      allDriveIds.length ? campusDrives.find({ _id: { $in: allDriveIds } }, { projection: { companyName: 1, role: 1 } }).toArray() : [],
    ]);
    const emailMap = new Map(userDocs.map((u) => [String(u._id), u.email]));
    const driveMap = new Map(driveDocs.map((d) => [String(d._id), d]));

    res.json({
      items: visible.map((c) => publicConversation(c, req.ownerId, emailMap, driveMap)),
    });
  });

  app.post("/api/chat/conversations", async (req, res) => {
    const { driveId, participantEmails = [], title = "" } = req.body || {};
    if (typeof driveId !== "string" || !ObjectId.isValid(driveId)) {
      return res.status(400).json({ error: "Select a valid campus drive." });
    }
    const drive = await campusDrives.findOne({ _id: new ObjectId(driveId) });
    if (!drive) return res.status(404).json({ error: "Campus drive not found." });

    const creatorRole = await chatService.activeInstitutionRole(req.ownerId, drive.institutionId);
    if (!creatorRole) {
      return res.status(403).json({ error: "Active membership in this drive's institution is required." });
    }
    if (creatorRole === "student" && drive.status !== "open") {
      return res.status(403).json({ error: "Students can only start conversations on open drives." });
    }

    const participantSet = new Set([String(req.ownerId)]);
    if (Array.isArray(participantEmails) && participantEmails.length) {
      const normalizedEmails = [...new Set(participantEmails.map((e) => String(e || "").trim().toLowerCase()).filter(Boolean))].slice(0, 20);
      const targetUsers = await users.find({ email: { $in: normalizedEmails } }, { projection: { _id: 1, email: 1 } }).toArray();
      if (targetUsers.length !== normalizedEmails.length) {
        return res.status(404).json({ error: "One or more participant accounts were not found." });
      }
      for (const tu of targetUsers) {
        const memRole = await chatService.activeInstitutionRole(tu._id, drive.institutionId);
        if (!memRole) {
          return res.status(403).json({ error: `User ${tu.email} is not an active member of this institution.` });
        }
        participantSet.add(String(tu._id));
      }
    } else if (creatorRole === "student") {
      // Default student-initiated drive chat connects with active officer(s) of the same institution.
      const officers = await memberships
        .find({ institutionId: drive.institutionId, role: "officer", status: "active" }, { projection: { userId: 1 } })
        .limit(10)
        .toArray();
      if (!officers.length) {
        return res.status(404).json({ error: "No active placement officers are assigned to this institution." });
      }
      for (const off of officers) participantSet.add(String(off.userId));
    }

    const participantIds = [...participantSet].sort().map((s) => new ObjectId(s));
    // Reuse existing conversation with exact same drive & participant set.
    const existing = await chatConversations.findOne({
      driveId: drive._id,
      institutionId: drive.institutionId,
      participantIds: { $all: participantIds, $size: participantIds.length },
    });
    const userDocs = await users.find({ _id: { $in: participantIds } }, { projection: { email: 1 } }).toArray();
    const emailMap = new Map(userDocs.map((u) => [String(u._id), u.email]));
    const driveMap = new Map([[String(drive._id), drive]]);

    if (existing) {
      return res.json(publicConversation(existing, req.ownerId, emailMap, driveMap));
    }

    const now = new Date();
    const doc = {
      _id: new ObjectId(),
      institutionId: drive.institutionId,
      driveId: drive._id,
      title: cleanPlainText(title).slice(0, 120) || `${drive.companyName} — ${drive.role}`,
      participantIds,
      lastSeq: 0,
      lastMessageAt: null,
      lastMessagePreview: "",
      readSeqByUser: {},
      createdBy: req.ownerId,
      createdAt: now,
      updatedAt: now,
    };
    await chatConversations.insertOne(doc);
    res.status(201).json(publicConversation(doc, req.ownerId, emailMap, driveMap));
  });

  app.get("/api/chat/conversations/:id/messages", async (req, res) => {
    const beforeSeq = req.query.beforeSeq !== undefined && req.query.beforeSeq !== "" ? Number(req.query.beforeSeq) : null;
    const afterSeq = req.query.afterSeq !== undefined && req.query.afterSeq !== "" ? Number(req.query.afterSeq) : null;
    const result = await chatService.listMessages(req.ownerId, req.params.id, {
      limit: req.query.limit,
      beforeSeq,
      afterSeq,
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result);
  });

  app.post("/api/chat/conversations/:id/messages", async (req, res) => {
    const result = await chatService.sendMessage(req.ownerId, req.params.id, req.body || {});
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(result.duplicate ? 200 : 201).json(result);
  });

  app.post("/api/chat/conversations/:id/read", async (req, res) => {
    const result = await chatService.markRead(req.ownerId, req.params.id, req.body?.seq);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result);
  });

  app.post("/api/chat/conversations/:id/participants/remove", async (req, res) => {
    const access = await chatService.verifyAccess(req.ownerId, req.params.id);
    if (access.error) return res.status(access.status).json({ error: access.error });
    if (access.role !== "officer") {
      return res.status(403).json({ error: "Only placement officers can remove participants." });
    }
    const targetId = req.body?.userId;
    if (typeof targetId !== "string" || !ObjectId.isValid(targetId)) {
      return res.status(400).json({ error: "Provide a valid participant userId." });
    }
    const targetObjId = new ObjectId(targetId);
    await chatConversations.updateOne(
      { _id: access.conversation._id },
      { $pull: { participantIds: targetObjId }, $set: { updatedAt: new Date() } },
    );
    getSockets?.()?.evictChatUser?.(targetObjId, String(access.conversation._id));
    await chatService.createAudit(
      req.ownerId, req.user.email, "officer", "chat.participant_removed",
      "conversation", access.conversation._id, access.conversation.institutionId,
      { removedUserId: targetId },
    );
    res.json({ removed: true, conversationId: String(access.conversation._id), userId: targetId });
  });

  app.post("/api/chat/messages/:messageId/report", async (req, res) => {
    const msgId = req.params.messageId;
    if (!ObjectId.isValid(msgId)) return res.status(400).json({ error: "Invalid message ID." });
    const reason = cleanPlainText(req.body?.reason).slice(0, 300);
    if (!reason) return res.status(400).json({ error: "Provide a brief report reason." });
    const msg = await chatMessages.findOne({ _id: new ObjectId(msgId) });
    if (!msg) return res.status(404).json({ error: "Message not found." });
    const access = await chatService.verifyAccess(req.ownerId, String(msg.conversationId));
    if (access.error) return res.status(access.status).json({ error: access.error });

    const already = (msg.reports || []).some((r) => r.reporterId.equals(req.ownerId));
    if (already) {
      return res.json({ reported: true, duplicate: true, reportCount: msg.reportCount || 0 });
    }
    const updated = await chatMessages.findOneAndUpdate(
      { _id: msg._id },
      {
        $push: { reports: { reporterId: req.ownerId, reason, createdAt: new Date() } },
        $inc: { reportCount: 1 },
      },
      { returnDocument: "after" },
    );
    await chatService.createAudit(
      req.ownerId, req.user.email, access.role, "chat.message_reported",
      "message", msg._id, msg.institutionId,
      { conversationId: String(msg.conversationId), reason },
    );
    res.status(201).json({ reported: true, duplicate: false, reportCount: updated.reportCount });
  });
}
