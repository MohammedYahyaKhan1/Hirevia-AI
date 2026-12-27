import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { io as ioClient } from "socket.io-client";
import { createApp } from "../server/app.js";
import { collections, ensureIndexes } from "../server/auth.js";
import { fakeMailbox } from "../server/mail.js";
import { bootstrapAdmin } from "../server/bootstrap-admin.js";

test("real-time chat: two tabs, reconnect catch-up, duplicate sends, plain text, reports, removed participant, membership revocation, cross-college isolation and Due now", async (t) => {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "chat_" + Date.now() + "_" + Math.floor(Math.random() * 1e6) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const app = createApp(db, "test-jwt-secret-with-at-least-32-characters-chat", mailbox, null, "34".repeat(32), null);
  const server = createServer(app);
  const sockets = app.locals.attachSockets(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const openClients = [];
  t.after(async () => {
    for (const s of openClients) s.disconnect();
    await sockets.close();
    server.closeAllConnections?.();
    server.close();
    try { await Promise.all(Object.values(db).map((c) => c.drop())); }
    finally { await client.close(); }
  });

  function browser() {
    const jar = new Map();
    const cookieHeader = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    async function send(method, p, body) {
      const cookie = cookieHeader();
      const res = await fetch(baseUrl + p, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(method !== "GET" && method !== "HEAD" ? { "X-Shortlane": "1" } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      for (const raw of res.headers.getSetCookie()) {
        const [pair] = raw.split(";");
        const eq = pair.indexOf("=");
        if (eq > 0) {
          const k = pair.slice(0, eq).trim();
          const v = pair.slice(eq + 1).trim();
          if (v) jar.set(k, v);
          else jar.delete(k);
        }
      }
      return res;
    }
    async function registerVerified(email) {
      assert.equal((await send("POST", "/api/auth/register", { email, password: "strong-password-123" })).status, 201);
      const code = mailbox.messages.filter((m) => m.to === email).at(-1).code;
      assert.equal((await send("POST", "/api/auth/verify-email", { code })).status, 200);
      return (await (await send("GET", "/api/auth/me")).json()).id;
    }
    async function connectSocket() {
      const s = ioClient(baseUrl, {
        path: "/socket.io",
        extraHeaders: { Cookie: cookieHeader(), Origin: baseUrl },
        transports: ["websocket"],
        reconnection: false,
      });
      openClients.push(s);
      await once(s, "connect");
      return s;
    }
    return { send, registerVerified, connectSocket };
  }

  const emitAck = (sock, event, payload) =>
    new Promise((resolve) => sock.emit(event, payload, resolve));

  const admin = browser();
  const officerA = browser();
  const officerB = browser();
  const studentA = browser();
  const studentA2 = browser();
  const studentB = browser();

  await admin.registerVerified("admin@chat.test");
  await officerA.registerVerified("off-a@chat.test");
  await officerB.registerVerified("off-b@chat.test");
  const stuAId = await studentA.registerVerified("stu-a@chat.test");
  await studentA2.registerVerified("stu-a2@chat.test");
  await studentB.registerVerified("stu-b@chat.test");

  await bootstrapAdmin(db, "admin@chat.test", "admin@chat.test");
  const instA = await (await admin.send("POST", "/api/admin/institutions", { name: "Chat College A" })).json();
  const instB = await (await admin.send("POST", "/api/admin/institutions", { name: "Chat College B" })).json();
  await admin.send("POST", "/api/admin/memberships", { email: "off-a@chat.test", role: "officer", status: "active", institutionId: instA.id });
  await admin.send("POST", "/api/admin/memberships", { email: "off-b@chat.test", role: "officer", status: "active", institutionId: instB.id });
  await admin.send("POST", "/api/admin/memberships", { email: "stu-a@chat.test", role: "student", status: "active", institutionId: instA.id });
  const mA2 = await (await admin.send("POST", "/api/admin/memberships", { email: "stu-a2@chat.test", role: "student", status: "active", institutionId: instA.id })).json();
  await admin.send("POST", "/api/admin/memberships", { email: "stu-b@chat.test", role: "student", status: "active", institutionId: instB.id });

  // Student A keeps private application & Due now
  assert.equal((await studentA.send("POST", "/api/applications", {
    company: "SoloCo", role: "SWE", stage: "Applied", followUp: "2020-01-01",
  })).status, 201);

  const driveA = await (await officerA.send("POST", "/api/officer/drives", {
    institutionId: instA.id, companyName: "Nimbus", role: "Intern", status: "open",
  })).json();

  // Student A creates private drive conversation with College A's officer
  const convRes = await studentA.send("POST", "/api/chat/conversations", { driveId: driveA.id });
  assert.equal(convRes.status, 201);
  const conv = await convRes.json();

  // Cross-college student & officer DENIED on conversation create, join, send, and history
  assert.equal((await studentB.send("POST", "/api/chat/conversations", { driveId: driveA.id })).status, 403);
  assert.equal((await officerB.send("GET", `/api/chat/conversations/${conv.id}/messages`)).status, 403);
  assert.equal((await studentB.send("POST", `/api/chat/conversations/${conv.id}/messages`, { text: "hi", clientMessageId: "cross-college-1" })).status, 403);
  const stuBSock = await studentB.connectSocket();
  const stuBJoin = await emitAck(stuBSock, "chat:join", { conversationId: conv.id });
  assert.equal(stuBJoin.status, 403);
  const stuBSend = await emitAck(stuBSock, "chat:send", { conversationId: conv.id, text: "intrude", clientMessageId: "cross-sock-1" });
  assert.equal(stuBSend.status, 403);

  // Two tabs for Student A + Officer A socket
  const tab1 = await studentA.connectSocket();
  const tab2 = await studentA.connectSocket();
  const offSock = await officerA.connectSocket();
  assert.equal((await emitAck(tab1, "chat:join", { conversationId: conv.id })).joined, true);
  assert.equal((await emitAck(tab2, "chat:join", { conversationId: conv.id })).joined, true);
  assert.equal((await emitAck(offSock, "chat:join", { conversationId: conv.id })).joined, true);

  // Live broadcast reaches BOTH tabs of Student A with plain text preserved
  const tab1Got = once(tab1, "chat:message");
  const tab2Got = once(tab2, "chat:message");
  const xssText = "<script>alert('xss')</script> Round 2 room?";
  const send1 = await emitAck(offSock, "chat:send", { conversationId: conv.id, text: xssText, clientMessageId: "msg-0001" });
  assert.equal(send1.duplicate, false);
  assert.equal(send1.message.seq, 1);
  const [m1] = await tab1Got;
  const [m2] = await tab2Got;
  assert.equal(m1.text, xssText);
  assert.equal(m2.text, xssText);

  // Duplicate sends via Socket.IO AND HTTP deduplicate cleanly
  const dupSock = await emitAck(offSock, "chat:send", { conversationId: conv.id, text: xssText, clientMessageId: "msg-0001" });
  assert.equal(dupSock.duplicate, true);
  assert.equal(dupSock.message.id, send1.message.id);
  const dupHttp = await officerA.send("POST", `/api/chat/conversations/${conv.id}/messages`, { text: xssText, clientMessageId: "msg-0001" });
  assert.equal(dupHttp.status, 200);
  assert.equal((await dupHttp.json()).duplicate, true);
  assert.equal(await db.chatMessages.countDocuments({ conversationId: { $exists: true } }), 1);

  // Reconnect after offline messages: disconnect Tab 2, send 2 messages, reconnect & catch up from afterSeq=1
  tab2.disconnect();
  await emitAck(offSock, "chat:send", { conversationId: conv.id, text: "Offline message 2", clientMessageId: "msg-0002" });
  await emitAck(offSock, "chat:send", { conversationId: conv.id, text: "Offline message 3", clientMessageId: "msg-0003" });

  // Persistent unread count for Student A is 3 until marked read
  const listBefore = await (await studentA.send("GET", "/api/chat/conversations")).json();
  assert.equal(listBefore.items[0].unreadCount, 3);

  const tab2Re = await studentA.connectSocket();
  const catchUp = await emitAck(tab2Re, "chat:join", { conversationId: conv.id, afterSeq: 1 });
  assert.equal(catchUp.joined, true);
  assert.deepEqual(catchUp.items.map((x) => x.seq), [2, 3]);

  // Mark read updates persistent unread count to 0
  const readRes = await (await studentA.send("POST", `/api/chat/conversations/${conv.id}/read`, { seq: 3 })).json();
  assert.equal(readRes.unreadCount, 0);

  // Report message (deduplicated per reporter)
  const rep1 = await studentA.send("POST", `/api/chat/messages/${send1.message.id}/report`, { reason: "Inappropriate tone" });
  assert.equal(rep1.status, 201);
  const rep2 = await studentA.send("POST", `/api/chat/messages/${send1.message.id}/report`, { reason: "Inappropriate tone" });
  assert.equal((await rep2.json()).duplicate, true);

  // Remove participant -> evicted on Socket.IO and blocked on HTTP/Socket
  const revokedEvt = once(tab1, "chat:revoked");
  const remRes = await officerA.send("POST", `/api/chat/conversations/${conv.id}/participants/remove`, { userId: stuAId });
  assert.equal(remRes.status, 200);
  await revokedEvt;
  assert.equal((await studentA.send("GET", `/api/chat/conversations/${conv.id}/messages`)).status, 403);
  assert.equal((await emitAck(tab1, "chat:send", { conversationId: conv.id, text: "after remove", clientMessageId: "msg-after-rem" })).status, 403);

  // Membership revocation immediately blocks chat access for Student A2
  const conv2 = await (await studentA2.send("POST", "/api/chat/conversations", { driveId: driveA.id })).json();
  assert.equal((await studentA2.send("POST", `/api/chat/conversations/${conv2.id}/messages`, { text: "before revoke", clientMessageId: "msg-a2-1" })).status, 201);
  const sA2Sock = await studentA2.connectSocket();
  const a2Revoked = once(sA2Sock, "chat:revoked");
  await admin.send("PATCH", `/api/admin/memberships/${mA2.id}`, { status: "revoked" });
  await a2Revoked;
  assert.equal((await studentA2.send("GET", `/api/chat/conversations/${conv2.id}/messages`)).status, 403);
  assert.equal((await emitAck(sA2Sock, "chat:join", { conversationId: conv2.id })).status, 403);

  // Due now remains untouched
  const dueCheck = await (await studentA.send("GET", "/api/applications?due=now&today=2026-12-23")).json();
  assert.equal(dueCheck.counts.dueNow, 1);
});
