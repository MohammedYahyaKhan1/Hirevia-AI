import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import { ObjectId } from "mongodb";

function parseCookies(header) {
  const cookies = {};
  if (typeof header !== "string" || !header) return cookies;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const raw = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(raw);
    } catch {
      cookies[key] = raw;
    }
  }
  return cookies;
}

function sameOrigin(handshake) {
  const origin = handshake.headers?.origin;
  if (!origin) return true;
  const host = handshake.headers?.["x-forwarded-host"] || handshake.headers?.host;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function attachSockets(httpServer, db, secret, notificationService, chatService = null) {
  const { users, sessions } = db;
  const io = new Server(httpServer, {
    path: "/socket.io",
    cors: false,
    serveClient: false,
    maxHttpBufferSize: 16 * 1024,
  });

  async function verifySession(cookieHeader) {
    const cookies = parseCookies(cookieHeader);
    if (!cookies.access) return null;
    let payload;
    try {
      payload = jwt.verify(cookies.access, secret, { algorithms: ["HS256"] });
    } catch {
      return null;
    }
    if (!ObjectId.isValid(payload?.sid) || !ObjectId.isValid(payload?.sub)) return null;
    const sessionId = new ObjectId(payload.sid);
    const ownerId = new ObjectId(payload.sub);
    const session = await sessions.findOne({ _id: sessionId, userId: ownerId, expiresAt: { $gt: new Date() } });
    if (!session) return null;
    const user = await users.findOne({ _id: ownerId }, { projection: { role: 1, emailVerified: 1, sessionVersion: 1 } });
    if (!user || user.emailVerified !== true || user.role !== "student") return null;
    if ((session.sessionVersion ?? 0) !== (user.sessionVersion ?? 0)) return null;
    return { ownerId, sessionId };
  }

  io.use(async (socket, next) => {
    try {
      if (!sameOrigin(socket.handshake)) return next(new Error("ORIGIN_MISMATCH"));
      const auth = await verifySession(socket.handshake.headers?.cookie);
      if (!auth) return next(new Error("UNAUTHORIZED"));
      socket.data.ownerId = auth.ownerId;
      socket.data.sessionId = auth.sessionId;
      next();
    } catch {
      next(new Error("UNAUTHORIZED"));
    }
  });

  io.on("connection", socket => {
    const room = "user:" + String(socket.data.ownerId);
    const sessionRoom = "session:" + String(socket.data.sessionId);
    socket.join(room);
    socket.join(sessionRoom);

    socket.on("notifications:sync", async (payload, ack) => {
      try {
        const auth = await verifySession(socket.handshake.headers?.cookie);
        if (!auth || !auth.ownerId.equals(socket.data.ownerId)) {
          socket.emit("auth:expired");
          socket.disconnect(true);
          if (typeof ack === "function") ack({ error: "UNAUTHORIZED" });
          return;
        }
        const raw = payload?.afterSeq;
        const afterSeq = Number.isInteger(raw) && raw >= 0 ? raw : 0;
        const missed = await notificationService.list(auth.ownerId, { afterSeq, limit: 100 });
        if (typeof ack === "function") ack(missed);
        else socket.emit("notifications:synced", missed);
      } catch {
        if (typeof ack === "function") ack({ error: "SYNC_FAILED" });
      }
    });

    if (chatService) {
      socket.on("chat:join", async (payload, ack) => {
        try {
          const auth = await verifySession(socket.handshake.headers?.cookie);
          if (!auth || !auth.ownerId.equals(socket.data.ownerId)) {
            socket.emit("auth:expired");
            socket.disconnect(true);
            if (typeof ack === "function") ack({ error: "UNAUTHORIZED" });
            return;
          }
          const convId = payload?.conversationId;
          const access = await chatService.verifyAccess(auth.ownerId, convId);
          if (access.error) {
            if (typeof ack === "function") ack({ error: access.error, status: access.status });
            return;
          }
          socket.join("chat:" + String(access.conversation._id));
          if (Number.isInteger(payload?.afterSeq) && payload.afterSeq >= 0) {
            const missed = await chatService.listMessages(auth.ownerId, String(access.conversation._id), {
              afterSeq: payload.afterSeq,
              limit: 100,
            });
            if (typeof ack === "function") ack({ joined: true, conversationId: String(access.conversation._id), ...missed });
            return;
          }
          if (typeof ack === "function") ack({ joined: true, conversationId: String(access.conversation._id) });
        } catch {
          if (typeof ack === "function") ack({ error: "JOIN_FAILED" });
        }
      });

      socket.on("chat:leave", (payload) => {
        if (typeof payload?.conversationId === "string" && /^[a-f0-9]{24}$/i.test(payload.conversationId)) {
          socket.leave("chat:" + payload.conversationId);
        }
      });

      socket.on("chat:send", async (payload, ack) => {
        try {
          const auth = await verifySession(socket.handshake.headers?.cookie);
          if (!auth || !auth.ownerId.equals(socket.data.ownerId)) {
            socket.emit("auth:expired");
            socket.disconnect(true);
            if (typeof ack === "function") ack({ error: "UNAUTHORIZED" });
            return;
          }
          const res = await chatService.sendMessage(auth.ownerId, payload?.conversationId, {
            text: payload?.text,
            clientMessageId: payload?.clientMessageId,
          });
          if (typeof ack === "function") ack(res);
        } catch {
          if (typeof ack === "function") ack({ error: "SEND_FAILED" });
        }
      });
    }
  });

  return {
    io,
    evictChatUser(userId, conversationId = null) {
      if (!userId) return;
      const userRoom = "user:" + String(userId);
      if (conversationId) {
        const chatRoom = "chat:" + String(conversationId);
        io.in(userRoom).socketsLeave(chatRoom);
        io.to(userRoom).emit("chat:revoked", { conversationId: String(conversationId) });
      } else {
        io.in(userRoom).fetchSockets().then((list) => {
          for (const s of list) {
            for (const r of [...s.rooms]) {
              if (r.startsWith("chat:")) s.leave(r);
            }
          }
        }).catch(() => {});
        io.to(userRoom).emit("chat:revoked", { all: true });
      }
    },
    disconnectSession(sessionId) {
      if (!sessionId) return;
      io.in("session:" + String(sessionId)).disconnectSockets(true);
    },
    disconnectUser(userId) {
      if (!userId) return;
      io.in("user:" + String(userId)).disconnectSockets(true);
    },
    close() {
      return new Promise(resolve => io.close(() => resolve()));
    },
  };
}
