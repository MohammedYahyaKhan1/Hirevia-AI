import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { MongoClient } from "mongodb";
import { io as ioClient } from "socket.io-client";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { fakePush } from "../server/push.js";
import { scheduler } from "../server/scheduler.js";

async function createFixture(t, { mailbox = fakeMailbox(), push = fakePush(), env = {} } = {}) {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "notif_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const secret = crypto.randomUUID() + crypto.randomUUID();
  const app = createApp(db, secret, mailbox, null, "ab".repeat(32), null, { push, env });
  const server = createServer(app);
  const sockets = app.locals.attachSockets(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const apiBase = origin + "/api";

  const openSockets = [];
  t.after(async () => {
    for (const s of openSockets) s.disconnect();
    await sockets.close();
    server.close();
    try {
      await Promise.all(Object.values(db).map((c) => c.drop()));
    } finally {
      await client.close();
    }
  });

  function browser() {
    let cookie = "";
    const req = async (method, path, body, csrf = true) => {
      const res = await fetch(apiBase + path, {
        method,
        headers: {
          "Content-Type": "application/json",
          cookie,
          ...(csrf && { "X-Shortlane": "1" }),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const setCookies = res.headers.getSetCookie?.() || [];
      if (setCookies.length) {
        cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
      }
      return res;
    };
    const registerAndVerify = async (email, password = "test-password-1") => {
      const reg = await req("POST", "/auth/register", { email, password });
      assert.equal(reg.status, 201);
      const user = await reg.json();
      const code = mailbox.messages.filter((m) => m.to === email.toLowerCase()).at(-1)?.code;
      assert.ok(code, "Verification code should be sent");
      const verified = await req("POST", "/auth/verify-email", { code });
      assert.equal(verified.status, 200);
      return user;
    };
    const connectSocket = async ({ extraHeaders = {}, autoConnect = true } = {}) => {
      const s = ioClient(origin, {
        path: "/socket.io",
        transports: ["websocket"],
        reconnection: false,
        autoConnect,
        extraHeaders: { cookie, origin, ...extraHeaders },
      });
      openSockets.push(s);
      if (!autoConnect) return s;
      await new Promise((resolve, reject) => {
        s.once("connect", resolve);
        s.once("connect_error", reject);
      });
      return s;
    };
    return {
      req,
      registerAndVerify,
      connectSocket,
      get cookie() { return cookie; },
      set cookie(v) { cookie = v; },
    };
  }

  return { db, app, mailbox, push, origin, browser, service: app.locals.notifications };
}

const sampleApp = {
  company: "SecretCorp",
  role: "Confidential Architect",
  stage: "Applied",
  notes: "Super private interview compensation note",
  followUp: "2028-02-29",
};

const sampleSub = (suffix = "1") => ({
  endpoint: `https://push.example.test/sub/${suffix}`,
  keys: {
    p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
    auth: "tBHItJI5svbpez7KI4CCXg",
  },
});

test("notification inbox CRUD, validation, unread count, and isolation between two signed-in browsers", async (t) => {
  const { browser, service } = await createFixture(t);
  const aliceBrowser = browser();
  const bobBrowser = browser();

  // Unauthenticated access denied
  assert.equal((await aliceBrowser.req("GET", "/notifications")).status, 401);
  await assert.rejects(aliceBrowser.connectSocket());

  // Cross-origin Socket.IO rejected
  const alice = await aliceBrowser.registerAndVerify("alice@example.org");
  const bob = await bobBrowser.registerAndVerify("bob@example.org");
  await assert.rejects(aliceBrowser.connectSocket({ extraHeaders: { origin: "https://evil.example" } }));

  const aliceSocket = await aliceBrowser.connectSocket();
  const bobSocket = await bobBrowser.connectSocket();

  const aliceEvents = [];
  const bobEvents = [];
  aliceSocket.on("notification:new", (e) => aliceEvents.push(e));
  aliceSocket.on("notification:read", (e) => aliceEvents.push({ type: "read", ...e }));
  bobSocket.on("notification:new", (e) => bobEvents.push(e));
  bobSocket.on("notification:read", (e) => bobEvents.push({ type: "read", ...e }));

  // Create application and advance stage for Alice -> triggers notification to Alice room ONLY
  const created = await (await aliceBrowser.req("POST", "/applications", sampleApp)).json();
  const updated = await aliceBrowser.req("PUT", "/applications/" + created._id, {
    ...sampleApp,
    stage: "Interview",
    version: 1,
  });
  assert.equal(updated.status, 200);

  await new Promise((r) => setTimeout(r, 100));
  assert.equal(aliceEvents.length, 2);
  assert.match(aliceEvents[0].notification.title, /Application submitted/);
  assert.equal(aliceEvents[1].unreadCount, 2);
  assert.match(aliceEvents[1].notification.title, /SecretCorp moved to Interview/);
  await aliceBrowser.req("POST", "/notifications/" + aliceEvents[0].notification.id + "/read");
  assert.equal(bobEvents.length, 0, "Bob must never receive Alice's real-time events");

  // Validate Bob cannot read, mark-read, or delete Alice's notification
  const aliceNotifId = aliceEvents[1].notification.id;
  assert.deepEqual((await (await bobBrowser.req("GET", "/notifications")).json()).items, []);
  assert.equal((await (await bobBrowser.req("GET", "/notifications/unread-count")).json()).unreadCount, 0);
  assert.equal((await bobBrowser.req("POST", `/notifications/${aliceNotifId}/read`)).status, 404);
  assert.equal((await bobBrowser.req("DELETE", `/notifications/${aliceNotifId}`)).status, 404);
  assert.equal((await aliceBrowser.req("POST", "/notifications/bad-id/read")).status, 400);

  // Mark read updates unread count and notifies Alice's socket only
  const readRes = await aliceBrowser.req("POST", `/notifications/${aliceNotifId}/read`);
  assert.equal(readRes.status, 200);
  assert.equal((await readRes.json()).unreadCount, 0);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(aliceEvents.at(-1).type, "read");
  assert.equal(bobEvents.length, 0);

  // Invalid query parameters rejected
  assert.equal((await aliceBrowser.req("GET", "/notifications?limit=0")).status, 400);
  assert.equal((await aliceBrowser.req("GET", "/notifications?beforeSeq=1&afterSeq=2")).status, 400);
  assert.equal((await aliceBrowser.req("GET", "/notifications?category=invalid")).status, 400);

  // Send two notifications to Bob and verify mark-all-read
  await service.notify({
    ownerId: bob.id,
    category: "goals",
    title: "Goal nudge 1",
    body: "1 application left today.",
  });
  await service.notify({
    ownerId: bob.id,
    category: "goals",
    title: "Goal nudge 2",
    body: "Keep going!",
  });
  assert.equal((await (await bobBrowser.req("GET", "/notifications/unread-count")).json()).unreadCount, 2);
  const allRead = await (await bobBrowser.req("POST", "/notifications/read-all")).json();
  assert.equal(allRead.updated, 2);
  assert.equal(allRead.unreadCount, 0);
  assert.equal((await (await aliceBrowser.req("GET", "/notifications/unread-count")).json()).unreadCount, 0);

  // Logout immediately disconnects Alice's socket
  const disconnected = new Promise((resolve) => aliceSocket.once("disconnect", resolve));
  await aliceBrowser.req("POST", "/auth/logout");
  await disconnected;
});

test("offline recovery catches up missed notifications on reconnect without duplicates", async (t) => {
  const { browser, service } = await createFixture(t);
  const aliceBrowser = browser();
  const alice = await aliceBrowser.registerAndVerify("offline@example.org");

  const socket1 = await aliceBrowser.connectSocket();
  const live = [];
  socket1.on("notification:new", (e) => live.push(e.notification));

  await service.notify({
    ownerId: alice.id,
    category: "reminders",
    title: "Before offline",
    body: "First event.",
    dedupeKey: "offline-1",
  });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(live.length, 1);
  const lastSeenSeq = live[0].seq;

  // Simulate going offline
  socket1.disconnect();

  // Notifications arrive while disconnected
  await service.notify({
    ownerId: alice.id,
    category: "reminders",
    title: "While offline 1",
    body: "Second event.",
    dedupeKey: "offline-2",
  });
  await service.notify({
    ownerId: alice.id,
    category: "applicationUpdates",
    title: "While offline 2",
    body: "Third event.",
    dedupeKey: "offline-3",
  });

  // Reconnect and sync missed via Socket.IO ack and REST afterSeq
  const socket2 = await aliceBrowser.connectSocket();
  const viaSocket = await new Promise((resolve) => {
    socket2.emit("notifications:sync", { afterSeq: lastSeenSeq }, resolve);
  });
  assert.equal(viaSocket.items.length, 2);
  assert.deepEqual(
    viaSocket.items.map((n) => n.title),
    ["While offline 2", "While offline 1"].reverse(),
  );
  assert.equal(viaSocket.unreadCount, 3);

  const viaRest = await (await aliceBrowser.req("GET", `/notifications?afterSeq=${lastSeenSeq}&limit=100`)).json();
  assert.equal(viaRest.items.length, 2);
  assert.equal(viaRest.latestSeq, viaSocket.latestSeq);
  assert.equal(viaRest.unreadCount, 3);
});

test("duplicate events deduplicate across inbox, Socket.IO, email, and push", async (t) => {
  const { browser, service, mailbox, push } = await createFixture(t);
  const aliceBrowser = browser();
  const alice = await aliceBrowser.registerAndVerify("dedupe@example.org");
  const initialMailCount = mailbox.messages.length;

  // Opt in to push + enable email for reminders
  const subRes = await aliceBrowser.req("POST", "/notifications/push/subscribe", sampleSub("dedupe"));
  assert.equal(subRes.status, 201);
  const prefsRes = await aliceBrowser.req("PUT", "/notifications/preferences", {
    emailEnabled: true,
    pushEnabled: true,
    categories: {
      applicationUpdates: { inApp: true, email: false, push: false },
      interviews: { inApp: true, email: false, push: false },
      reminders: { inApp: true, email: true, push: true },
      goals: { inApp: true, email: false, push: false },
    },
  });
  assert.equal(prefsRes.status, 200);

  const socket = await aliceBrowser.connectSocket();
  const emitted = [];
  socket.on("notification:new", (e) => emitted.push(e));

  const payload = {
    ownerId: alice.id,
    category: "reminders",
    title: "Follow-up with SecretCorp",
    body: "Send reply about Confidential Architect role.",
    lockScreenText: "You have a reminder waiting in Hirevia AI.",
    dedupeKey: "unique-event-42",
  };

  // Concurrent duplicate invocations
  const results = await Promise.all([
    service.notify(payload),
    service.notify(payload),
    service.notify(payload),
  ]);
  assert.equal(results.filter((r) => r.duplicate === false).length, 1);
  assert.equal(results.filter((r) => r.duplicate === true).length, 2);

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(emitted.length, 1, "Socket.IO must emit only once");
  assert.equal(mailbox.messages.length - initialMailCount, 1, "Email must send only once");
  assert.equal(push.sent.length, 1, "Push must send only once");

  // Lock-screen privacy: push payload must never contain sensitive details
  const serializedPush = JSON.stringify(push.sent[0].payload);
  assert.ok(!serializedPush.includes("SecretCorp"));
  assert.ok(!serializedPush.includes("Confidential Architect"));
  assert.ok(!serializedPush.includes("dedupe@example.org"));
  assert.equal(push.sent[0].payload.body, "You have a reminder waiting in Hirevia AI.");

  // Verify inbox has exactly one row
  const list = await (await aliceBrowser.req("GET", "/notifications")).json();
  assert.equal(list.items.length, 1);
});

test("revoked push subscriptions (404/410) are removed automatically and cross-user rebinding works", async (t) => {
  const { browser, service, push, db } = await createFixture(t);
  const aliceBrowser = browser();
  const bobBrowser = browser();
  const alice = await aliceBrowser.registerAndVerify("push-alice@example.org");
  await bobBrowser.registerAndVerify("push-bob@example.org");

  const sub1 = await (await aliceBrowser.req("POST", "/notifications/push/subscribe", sampleSub("revoked-410"))).json();
  const sub2 = await (await aliceBrowser.req("POST", "/notifications/push/subscribe", sampleSub("healthy"))).json();
  assert.ok(sub1.id && sub2.id);

  await aliceBrowser.req("PUT", "/notifications/preferences", {
    emailEnabled: false,
    pushEnabled: true,
    categories: {
      applicationUpdates: { inApp: true, email: false, push: true },
      interviews: { inApp: true, email: false, push: false },
      reminders: { inApp: true, email: false, push: false },
      goals: { inApp: true, email: false, push: false },
    },
  });

  // Invalid subscription URL rejected
  assert.equal((await aliceBrowser.req("POST", "/notifications/push/subscribe", {
    endpoint: "http://insecure.example.test/sub",
    keys: sampleSub().keys,
  })).status, 400);

  // Bob cannot delete Alice's subscription
  assert.equal((await bobBrowser.req("DELETE", `/notifications/push/subscriptions/${sub2.id}`)).status, 404);

  // Simulate 410 Gone for sub1 only
  push.setNextError((sub) => (sub.endpoint.includes("revoked-410") ? { statusCode: 410, message: "Gone" } : null));
  await service.notify({
    ownerId: alice.id,
    category: "applicationUpdates",
    title: "Update",
    body: "Stage changed.",
    dedupeKey: "push-test-1",
  });

  assert.equal(push.sent.length, 1);
  assert.ok(push.sent[0].endpoint.includes("healthy"));
  const remaining = await (await aliceBrowser.req("GET", "/notifications/preferences")).json();
  assert.equal(remaining.subscriptions.length, 1);
  assert.equal(remaining.subscriptions[0].id, sub2.id);

  // Shared browser account switch: Bob subscribes to same endpoint -> rebounds away from Alice
  await bobBrowser.req("POST", "/notifications/push/subscribe", sampleSub("healthy"));
  const aliceAfter = await (await aliceBrowser.req("GET", "/notifications/preferences")).json();
  assert.equal(aliceAfter.subscriptions.length, 0);
  const bobAfter = await (await bobBrowser.req("GET", "/notifications/preferences")).json();
  assert.equal(bobAfter.subscriptions.length, 1);

  // Explicit unsubscribe removes record
  assert.equal((await bobBrowser.req("POST", "/notifications/push/unsubscribe", { endpoint: sampleSub("healthy").endpoint })).status, 204);
  assert.equal(await db.pushSubscriptions.countDocuments(), 0);
});

test("disabled email via env, profile, global toggle, or category preference suppresses email delivery", async (t) => {
  await t.test("EMAIL_ENABLED=false disables email globally", async (st) => {
    const { browser, service, mailbox } = await createFixture(st, { env: { EMAIL_ENABLED: "false" } });
    const aliceBrowser = browser();
    const alice = await aliceBrowser.registerAndVerify("env-disabled@example.org");
    const before = mailbox.messages.length;

    const prefs = await (await aliceBrowser.req("GET", "/notifications/preferences")).json();
    assert.equal(prefs.email.configured, false);

    const outcome = await service.notify({
      ownerId: alice.id,
      category: "reminders",
      title: "Reminder",
      body: "No email should be sent.",
      dedupeKey: "env-disabled-1",
    });
    assert.equal(outcome.channels.email, "disabled");
    assert.equal(mailbox.messages.length, before);
  });

  await t.test("profile email toggle and category email toggle suppress email", async (st) => {
    const { browser, service, mailbox } = await createFixture(st);
    const aliceBrowser = browser();
    const alice = await aliceBrowser.registerAndVerify("pref-disabled@example.org");
    const before = mailbox.messages.length;

    // Disable email via Profile settings -> must suppress notification email
    const profilePut = await aliceBrowser.req("PUT", "/me/profile", {
      name: "Alice",
      notificationPreferences: { email: false, jobAlerts: true, applicationReminders: true },
    });
    assert.equal(profilePut.status, 200);

    const r1 = await service.notify({
      ownerId: alice.id,
      category: "reminders",
      title: "Reminder 1",
      body: "Suppressed by profile.",
      dedupeKey: "pref-disabled-1",
    });
    assert.equal(r1.channels.email, "disabled");
    assert.equal(mailbox.messages.length, before);

    // Re-enable email in Profile, but disable email for applicationUpdates category
    await aliceBrowser.req("PUT", "/me/profile", {
      name: "Alice",
      notificationPreferences: { email: true, jobAlerts: true, applicationReminders: true },
    });
    await aliceBrowser.req("PUT", "/notifications/preferences", {
      emailEnabled: true,
      pushEnabled: false,
      categories: {
        applicationUpdates: { inApp: true, email: false, push: false },
        interviews: { inApp: true, email: true, push: false },
        reminders: { inApp: true, email: true, push: false },
        goals: { inApp: true, email: false, push: false },
      },
    });

    const r2 = await service.notify({
      ownerId: alice.id,
      category: "applicationUpdates",
      title: "Stage update",
      body: "In-app only.",
      dedupeKey: "pref-disabled-2",
    });
    assert.equal(r2.channels.email, "disabled");
    assert.equal(mailbox.messages.length, before);

    const r3 = await service.notify({
      ownerId: alice.id,
      category: "interviews",
      title: "Interview scheduled",
      body: "Email enabled for interviews.",
      dedupeKey: "pref-disabled-3",
    });
    assert.equal(r3.channels.email, "sent");
    assert.equal(mailbox.messages.length, before + 1);
  });
});

test("reminder scheduler onDeliver creates deduplicated inbox notifications without double emailing", async (t) => {
  const { browser, db, service, mailbox } = await createFixture(t);
  const aliceBrowser = browser();
  await aliceBrowser.registerAndVerify("rem-notif@example.org");
  const before = mailbox.messages.length;

  await aliceBrowser.req("PUT", "/me/reminders", {
    enabled: true,
    inApp: true,
    email: false,
    applicationReminders: true,
    daily: false,
    weekly: false,
    leadMinutes: 30,
    quietStart: "00:00",
    quietEnd: "00:00",
    timeZone: "UTC",
  });
  await aliceBrowser.req("POST", "/applications", { ...sampleApp, followUp: "2027-01-04" });

  let now = new Date("2027-01-04T08:30:00Z");
  const w = scheduler(db, mailbox, () => now, {
    onDeliver: async ({ ownerId, job, target }) => {
      await service.notify({
        ownerId,
        category: "reminders",
        title: target.label,
        body: target.text,
        dedupeKey: "reminder:" + job._id,
        skipEmail: true,
      });
    },
  });
  await w.schedule();
  assert.equal(await w.deliverOne(), true);
  assert.equal(mailbox.messages.length, before, "skipEmail must avoid duplicate email");
  const list = await (await aliceBrowser.req("GET", "/notifications")).json();
  assert.equal(list.items.length, 2);
  assert.equal(list.items.filter(item => item.category === "reminders").length, 1);
});

test("single coordinated service worker handles PWA shell caching and push without caching API data", () => {
  const sw = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  const manifest = JSON.parse(readFileSync(new URL("../public/manifest.webmanifest", import.meta.url), "utf8"));
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

  assert.match(sw, /startsWith\("\/api\/"\)/);
  assert.match(sw, /startsWith\("\/socket\.io\/"\)/);
  assert.match(sw, /addEventListener\("push"/);
  assert.match(sw, /addEventListener\("notificationclick"/);
  assert.match(sw, /safePath/);
  assert.equal(manifest.start_url, "/");
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
});

test("development inbox records, actions, deadline deduplication and owner-only reset", async t => {
  const { browser, db, mailbox }=await createFixture(t,{env:{NODE_ENV:"development"}});
  const alice=browser(), bob=browser();
  await alice.registerAndVerify("inbox-a@example.org");
  await bob.registerAndVerify("inbox-b@example.org");
  const before=mailbox.messages.length;
  const load=async reset=>{
    const response=await alice.req("POST","/notifications/demo",{zone:"Asia/Kolkata",reset});
    assert.equal(response.status,200);
  };
  const list=async()=> (await alice.req("GET","/notifications?limit=100")).json();
  await load(false);
  await load(false);
  const data=await list();
  assert.equal(data.items.length,15);
  assert.equal(data.unreadCount,15);
  assert.ok(data.items.every(n=>n.demo && n.action && (n.sample || n.link.startsWith("/#view="))));
  assert.equal((await (await bob.req("GET","/notifications")).json()).items.length,0);
  const wipro=data.items.find(n=>n.action==="Apply Now");
  const path="/notifications/"+wipro.id;
  const change=async action=>(await alice.req("PATCH",path,{action})).json();
  assert.equal((await bob.req("PATCH",path,{action:"apply"})).status,404);
  assert.equal((await change("save")).notification.starred,true);
  const saved = await (await alice.req("GET","/applications/dashboard")).json();
  assert.equal(saved.items.length,0);
  assert.ok(saved.deadlines.some(d=>d.isDemo && d._id===wipro.id));
  const [first, again] = await Promise.all([change("apply"), change("apply")]);
  assert.equal(first.notification.sample.status,"Applied");
  assert.equal(first.notification.applicationId,again.notification.applicationId);
  const dashboard = await (await alice.req("GET","/applications/dashboard")).json();
  assert.equal(dashboard.items.filter(a => a.notificationId === wipro.id && a.isDemo).length,1);
  assert.equal(dashboard.items[0]._id,first.notification.applicationId);
  assert.equal((await (await bob.req("GET","/applications/dashboard")).json()).items.length,0);
  assert.equal((await change("unread")).unreadCount,15);
  await change("star");
  assert.equal((await change("archive")).unreadCount,14);
  const restored=(await change("restore"));
  assert.ok(restored.notification.starred && !restored.notification.archived);
  assert.equal(restored.unreadCount,15);
  await alice.req("POST","/notifications/read-all");
  assert.equal((await list()).unreadCount,0);
  await alice.req("DELETE",path);
  assert.equal((await list()).items.length,14);
  await alice.req("POST","/applications",{...sampleApp,followUp:"2020-01-01"});
  for(let i=0;i<2;i++) assert.equal((await alice.req("POST","/notifications/check")).status,204);
  await load(true);
  const final=await list();
  assert.equal(final.items.filter(n=>n.demo).length,15);
  assert.equal(final.items.filter(n=>n.title.includes("Overdue")).length,1);
  assert.equal(final.items.filter(n=>!n.demo).length,2);
  assert.equal(mailbox.messages.length,before);
  assert.equal(await db.emailUpdates.countDocuments(),0);
});

test("real drive, interview and offer alerts deduplicate and stay inside the student's account",async t=>{
  const {ObjectId}=await import("mongodb");
  const {announceDrive}=await import("../server/inbox.js");
  const {db,browser,app}=await createFixture(t,{env:{NODE_ENV:"production"}});
  const alice=browser(),bob=browser();
  const ownerId=new ObjectId((await alice.registerAndVerify("events@example.org")).id);
  await bob.registerAndVerify("outsider@example.org");
  assert.equal((await alice.req("POST","/notifications/demo",{zone:"UTC"})).status,404);
  const institutionId=new ObjectId();
  await db.memberships.insertOne({institutionId,userId:ownerId,status:"active",role:"student"});
  const drive={_id:new ObjectId(),institutionId,companyName:"CampusCo",role:"Developer",status:"open",deadline:new Date(Date.now()+3600000)};
  await db.campusDrives.insertOne(drive);
  const a=await (await alice.req("POST","/applications",{...sampleApp,followUp:""})).json();
  const offer=await alice.req("POST","/offers",{company:a.company,role:a.role,applicationId:a._id,annualCtc:700000});
  assert.equal(offer.status,201);
  await db.interviews.insertOne({ownerId,applicationId:new ObjectId(a._id),status:"Scheduled",round:"Technical",start:new Date(Date.now()+7200000)});
  for(let i=0;i<2;i++) {
    await announceDrive(app,db,drive);
    assert.equal((await alice.req("POST","/notifications/check")).status,204);
  }
  const list=await (await alice.req("GET","/notifications")).json();
  for(const prefix of ["Application submitted","New placement drive","Registration closing","Offer received","Upcoming interview"])
    assert.equal(list.items.filter(item=>item.title.startsWith(prefix)).length,1,prefix);
  assert.equal((await (await bob.req("GET","/notifications")).json()).unreadCount,0);
  const alert = list.items.find(n=>n.offerId);
  assert.equal(alert.decision,"Pending");
  const accept = client=>client.req("PATCH","/notifications/"+alert.id,{action:"accept"});
  assert.equal((await accept(bob)).status,404);
  assert.equal((await accept(alice)).status,200);
  assert.equal((await accept(alice)).status,200);
  const dashboard = await (await alice.req("GET","/applications/dashboard")).json();
  assert.deepEqual(dashboard.offers.map(o=>o.acceptanceStatus),["Accepted"]);
  assert.equal(await db.notifications.countDocuments({ownerId,decision:"Accepted"}),2);
});
