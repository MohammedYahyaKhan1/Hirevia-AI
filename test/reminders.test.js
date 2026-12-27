import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { disabledMailbox, fakeMailbox } from "../server/mail.js";
import { scheduler } from "../server/scheduler.js";
import { isDue } from "../fields.js";

async function reminderTestFixture(t) {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "rem_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const authMailbox = fakeMailbox();
  const server = createServer(createApp(db, crypto.randomUUID() + crypto.randomUUID(), authMailbox));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  t.after(async () => {
    server.close();
    try {
      await Promise.all(Object.values(db).map((c) => c.drop()));
    } finally {
      await client.close();
    }
  });

  let cookie = "";
  const req = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", cookie, "X-Shortlane": "1" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookies = res.headers.getSetCookie?.() || [];
    if (setCookies.length) cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
    return res;
  };

  await req("POST", "/auth/register", { email: "student@example.org", password: "test-password-1" });
  await req("POST", "/auth/verify-email", { code: authMailbox.messages.at(-1).code });

  const defaults = (await (await req("GET", "/me/reminders")).json()).settings;
  const setPrefs = (patch = {}) => req("PUT", "/me/reminders", {
    ...defaults,
    enabled: true,
    timeZone: "Asia/Kolkata",
    leadMinutes: 30,
    quietStart: "21:00",
    quietEnd: "08:00",
    daily: false,
    weekly: false,
    ...patch,
  });

  return { db, req, setPrefs };
}

test("reminder scheduler registers only available event sources and preserves Due now", async (t) => {
  const { db, req, setPrefs } = await reminderTestFixture(t);
  assert.equal((await setPrefs()).status, 200);

  // Only followUp is populated; deadline, assessmentDate, offerDeadline and interviews are absent.
  const app = await (await req("POST", "/applications", {
    company: "Acme",
    role: "SWE",
    stage: "Applied",
    followUp: "2027-01-04",
  })).json();

  let now = new Date("2027-01-04T02:00:00Z"); // 07:30 IST (inside quiet hours)
  const delivery = fakeMailbox();
  const w = scheduler(db, delivery, () => new Date(now));
  await w.schedule();

  const jobs = await db.reminderJobs.find({ state: "pending" }).toArray();
  assert.equal(jobs.length, 2); // followUp email + inApp only
  assert.ok(jobs.every((j) => j.event === "followUp/" + app._id));
  // 09:00 IST minus 30m = 08:30 IST = 03:00Z (outside quiet hours 21:00-08:00)
  assert.ok(jobs.every((j) => j.due.toISOString() === "2027-01-04T03:00:00.000Z"));

  // Due now behaviour remains completely independent of reminder state.
  assert.equal(isDue(app, "2027-01-03"), false);
  assert.equal(isDue(app, "2027-01-04"), true);
  assert.equal(isDue(app, "2027-01-05"), true);
  assert.equal(isDue({ ...app, stage: "Closed" }, "2027-01-05"), false);
});

test("reminder scheduler recovers after downtime, skips expired events, and cancels disabled email", async (t) => {
  const { db, req, setPrefs } = await reminderTestFixture(t);
  assert.equal((await setPrefs({ quietStart: "00:00", quietEnd: "00:00" })).status, 200);

  const app = await (await req("POST", "/applications", {
    company: "Beta",
    role: "Backend",
    stage: "Applied",
    followUp: "2027-01-04",
  })).json();
  const interview = await (await req("POST", "/interviews", {
    applicationId: app._id,
    round: "Screen",
    timeZone: "Asia/Kolkata",
    start: "2027-01-04T09:00",
    end: "2027-01-04T10:00",
  })).json();

  // Schedule at 08:00 IST (02:30Z)
  let now = new Date("2027-01-04T02:30:00Z");
  const w1 = scheduler(db, fakeMailbox(), () => new Date(now));
  await w1.schedule();
  assert.equal(await db.reminderJobs.countDocuments({ state: "pending" }), 4);

  // Worker crashes with expired lease; restarts at 04:00Z (09:30 IST):
  // - interview (09:00 IST) expired -> cancelled
  // - followUp (valid until end of 2027-01-04) still valid -> delivered with disabledMailbox cancelling email
  await db.reminderJobs.updateMany(
    { state: "pending" },
    { $set: { lease: "dead-worker", leaseUntil: new Date("2027-01-04T03:00:00Z") } },
  );
  now = new Date("2027-01-04T04:00:00Z");
  const w2 = scheduler(db, disabledMailbox(), () => new Date(now));
  while (await w2.deliverOne()) {}

  const interviewJobs = await db.reminderJobs.find({ event: "interview/" + interview._id }).toArray();
  assert.equal(interviewJobs.length, 2);
  assert.ok(interviewJobs.every((j) => j.state === "cancelled"));

  const followUpEmail = await db.reminderJobs.findOne({ event: "followUp/" + app._id, channel: "email" });
  const followUpInApp = await db.reminderJobs.findOne({ event: "followUp/" + app._id, channel: "inApp" });
  assert.equal(followUpEmail.state, "cancelled");
  assert.equal(followUpInApp.state, "sent");
});

test("reminder preferences sync emailEnabled with notification settings and defer overnight quiet hours", async (t) => {
  const { db, req, setPrefs } = await reminderTestFixture(t);

  // Disable email via reminders -> notification preferences reflect disabled email
  assert.equal((await setPrefs({ email: false })).status, 200);
  const np1 = await (await req("GET", "/notifications/preferences")).json();
  assert.equal(np1.preferences.emailEnabled, false);

  // Re-enable email via reminders -> notification preferences reflect enabled email
  assert.equal((await setPrefs({ email: true })).status, 200);
  const np2 = await (await req("GET", "/notifications/preferences")).json();
  assert.equal(np2.preferences.emailEnabled, true);

  // Interview at 07:30 IST with 30m lead time (07:00 IST) falls in overnight quiet hours 21:00-08:00.
  // Because 08:00 > interview expiry (07:31), scheduler must skip scheduling that stale alert.
  const app = await (await req("POST", "/applications", {
    company: "Gamma",
    role: "Intern",
    stage: "Applied",
    followUp: "",
  })).json();
  await req("POST", "/interviews", {
    applicationId: app._id,
    round: "Early",
    timeZone: "Asia/Kolkata",
    start: "2027-01-04T07:30",
    end: "2027-01-04T08:30",
  });
  // Assessment on 2027-01-04 with 12h lead time (21:00 previous day) defers to 08:00 IST.
  const latest = await (await req("GET","/applications/"+app._id)).json();
  assert.equal(latest.stage,"Interview");
  assert.equal((await req("PUT", "/applications/" + app._id, {
    company: "Gamma",
    role: "Intern",
    stage: latest.stage,
    assessmentDate: "2027-01-04",
    version: latest.version,
  })).status,200);
  // First test with 30m lead time: interview at 07:30 IST -> 07:00 IST falls in quiet hours 21:00-08:00.
  // Because 08:00 > interview expiry (07:31), scheduler must skip scheduling that stale alert.
  const wEarly = scheduler(db, fakeMailbox(), () => new Date("2027-01-03T12:00:00Z"));
  await wEarly.schedule();
  assert.equal(await db.reminderJobs.countDocuments({ event: { $regex: "^interview/" } }), 0);

  // Next test with 12h lead time: assessmentDate 2027-01-04 (09:00 - 12h = 21:00 prev day) defers to 08:00 IST.
  assert.equal((await setPrefs({ leadMinutes: 720, quietStart: "21:00", quietEnd: "08:00" })).status, 200);
  await wEarly.schedule();
  const assessmentJobs = await db.reminderJobs.find({ event: "assessmentDate/" + app._id }).toArray();
  assert.equal(assessmentJobs.length, 2);
  assert.ok(assessmentJobs.every((j) => j.due.toISOString() === "2027-01-04T02:30:00.000Z")); // 08:00 IST
});
