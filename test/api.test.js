import { scheduler } from "../server/scheduler.js";
import { runCalendarJob } from "../server/calendarSync.js";
import { fakeMailbox } from "../server/mail.js";
import { collections, ensureIndexes } from "../server/auth.js";
import { migrate } from "../server/migrate.js";
import test from "node:test";
import assert from "node:assert/strict";
import { MongoClient } from "mongodb";
import { createApp } from "../server/app.js";
import { validate, isDue } from "../fields.js";
import { once } from "node:events";

const sample = {
  company: "  Orbit  ",
  role: "Developer",
  stage: "Applied",
  followUp: "2028-02-29",
};
test("rejects impossible dates, invalid stages, wrong types and blank or oversized text", () => {
  for (const patch of [
    { company: " " },
    { role: 42 },
    { notes: "x".repeat(601) },
    { stage: "Pending" },
    { followUp: "2027-02-29" },
  ]) {
    assert.ok(validate({ ...sample, ...patch }).error);
  }
});
async function fixture(t, google = null, calendar = null, realtime = false) {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "test_" + crypto.randomUUID());
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const server = (await import("node:http")).createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    try {
      await Promise.all(Object.values(db).map(c => c.drop()));
    } finally {
      await client.close();
    }
  });
  const url = "http://127.0.0.1:" + server.address().port + "/api";
  if (google) google.redirectUri = url + "/auth/google/callback";
  if (calendar) calendar.redirectUri = url + "/auth/calendar/callback";
  const app = createApp(db, crypto.randomUUID(), mailbox, google, 'ab'.repeat(32), calendar);
  server.on("request", app);
  if (realtime) {
    const sockets = app.locals.attachSockets(server);
    t.after(() => sockets.close());
  }
  let cookie = "";
  const send = (method, path = "", data, csrf = true, key) =>
    fetch(url + (path.startsWith("/campus/") || path.startsWith("/auth/") || path.startsWith("/analytics") || path.startsWith("/exports/") || path.startsWith("/calendar") || path.startsWith("/interviews") || path.startsWith("/goals") || path.startsWith("/me/") ? "" : "/applications") + path, {
      method, redirect: "manual",
      headers: { "Content-Type": "application/json", cookie, ...(key && { "Idempotency-Key": key }), ...(csrf && { "X-Shortlane": "1" }) },
      body: JSON.stringify(data),
    });
  const credentials = { email: " Alice@Example.org ", password: "test-password", role: "admin" };
  async function account(action, body, status) {
    const response = await send("POST", "/auth/" + action, body);
    assert.equal(response.status, status);
    const cookies = response.headers.getSetCookie();
    assert.equal(cookies.length, 2);
    assert.ok(cookies.every(c => /HttpOnly/.test(c) && /SameSite=Strict/.test(c)));
    cookie = cookies.map(c => c.split(";")[0]).join("; ");
    return response.json();
  }
  return { url, db, mailbox, send, account, credentials, get cookie() { return cookie; }, set cookie(value) { cookie = value; } };
}

test("authenticated CRUD, account isolation, legacy migration and session lifecycle with MongoDB", async t => {
  const client = await fixture(t);
  const { db, mailbox, send, account, credentials } = client;
  await db.applications.insertOne({ ...sample, company: "Legacy" });
  assert.equal((await send("GET")).status, 401);
  assert.equal((await send("POST", "/auth/register", credentials, false)).status, 403);
  const alice = await account("register", credentials, 201);
  assert.deepEqual(alice, { id: alice.id, email: "alice@example.org", role: "student", emailVerified: false, googleLinked: false, hasPassword: true });
  assert.equal((await send("POST", "/auth/register", { ...credentials, email: alice.email })).status, 409);
  assert.deepEqual(await (await send("GET", "/auth/me")).json(), alice);
  const verify = code => send("POST", "/auth/verify-email", { code });
  assert.equal((await send("GET")).status, 403);
  assert.equal((await send("POST", "", sample)).status, 403);
  assert.equal((await verify(mailbox.messages.at(-1).code)).status, 200);
  const list = async () => (await send("GET")).json();
  assert.deepEqual(await list(), []);
  assert.equal((await send("POST", "", sample, false)).status, 403);
  const created = await send("POST", "", { ...sample, ownerId: "spoofed" });
  assert.equal(created.status, 201);
  const path = "/" + (await created.json())._id;
  assert.equal((await list())[0].company, "Orbit");
  assert.equal(
    (await send("PUT", path, { ...sample, stage: "Offer", version: 1 })).status,
    200,
  );
  assert.equal((await send("PUT", path, {})).status, 400);
  assert.equal((await list())[0].stage, "Offer");
  const original = client.cookie;
  await t.test("foreign IDs and migration ownership", async () => {
    const bob = await account("register", { ...credentials, email: "bob@example.org" }, 201);
    assert.equal((await verify(mailbox.messages.at(-1).code)).status, 200);
    assert.deepEqual(await list(), []);
    assert.equal((await send("GET", path)).status, 404);
    assert.equal((await send("PUT", path, { ...sample, version: 2 })).status, 404);
    assert.equal((await send("DELETE", path)).status, 404);
    assert.equal((await migrate(db, bob.id)).count, 1);
    await assert.rejects(migrate(db, bob.id, alice.email));
    await assert.rejects(migrate(db, crypto.randomUUID().replaceAll("-", "").slice(0,24), bob.email));
    assert.deepEqual(await list(), []);
    assert.equal((await migrate(db, bob.id, bob.email)).assigned, 1);
    assert.equal((await migrate(db, alice.id, alice.email)).assigned, 0);
    assert.deepEqual((await list()).map(r => r.company), ["Legacy"]);
  });
  await t.test("refresh rotates and logout revokes both credentials", async () => {
    client.cookie = original;
    await account("refresh", undefined, 200);
    const rotated = client.cookie;
    client.cookie = original;
    assert.equal((await send("POST", "/auth/refresh")).status, 401);
    client.cookie = rotated;
    assert.equal((await send("POST", "/auth/logout")).status, 204);
    assert.equal((await send("GET")).status, 401);
    assert.equal((await send("POST", "/auth/refresh")).status, 401);
  });
  const failure = email => send("POST", "/auth/login", { email, password: "incorrect" }).then(r => r.json());
  assert.deepEqual(await failure(alice.email), await failure("missing@example.org"));
  await account("login", credentials, 200);
  assert.equal((await list())[0].stage, "Offer");
  assert.equal((await send("DELETE", "/bad")).status, 400);
  assert.equal((await send("DELETE", path, { version: 2 })).status, 204);
  assert.equal((await send("DELETE", path)).status, 404);
  assert.deepEqual(await list(), []);
  await t.test("rate limits repeated registration attempts", async () => {
    let status;
    for (let i = 0; i < 21 && status !== 429; i++)
      status = (await send("POST", "/auth/register", {})).status;
    assert.equal(status, 429);
  });
});

test("email verification and password recovery", async t => {
  const { db, mailbox, send, account, credentials } = await fixture(t);
  const { email } = await account("register", credentials, 201);
  const post = (path, data) => send("POST", "/auth/" + path, data);
  const verify = code => post("verify-email", { code });
  const forgot = address => post("forgot-password", { email: address });
  const password = "new-test-password";
  const reset = code => post("reset-password", { email, code, password });
  const latest = () => mailbox.messages.at(-1).code;
  const age = field => db.users.updateOne({ email }, { $set: { [field]: new Date(0) } });

  const first = latest();
  assert.equal(mailbox.messages[0].purpose, "verify");
  const stored = (await db.users.findOne({ email })).verifyChallenge;
  assert.match(stored.hash, /^[a-f0-9]{64}$/);
  assert.equal(stored.code, undefined);
  assert.equal((await post("resend")).status, 200);
  assert.equal(mailbox.messages.length, 1);
  await age("verifyChallenge.expiresAt");
  assert.equal((await verify(first)).status, 400);
  await age("verifyChallenge.sentAt");
  await post("resend");
  const second = latest();
  assert.equal(mailbox.messages.length, 2);
  await age("verifyChallenge.sentAt");
  await post("resend");
  const current = latest();
  assert.equal((await verify(second)).status, 400);

  const unknown = await forgot("unknown@example.org");
  const known = await forgot(credentials.email);
  assert.equal(unknown.status, 200);
  assert.equal(known.status, 200);
  assert.deepEqual(await unknown.json(), await known.json());
  assert.equal(mailbox.messages.length, 4);
  assert.equal(mailbox.messages.at(-1).purpose, "reset");
  const recovery = latest();
  assert.equal((await reset(current)).status, 400);
  assert.equal((await verify(recovery)).status, 400);
  assert.equal((await verify(current)).status, 200);
  assert.equal((await verify(current)).status, 400);
  assert.equal((await send("GET")).status, 200);
  await age("resetChallenge.expiresAt");
  assert.equal((await reset(recovery)).status, 400);
  await age("resetChallenge.sentAt");
  await forgot(email);
  const locked = latest();
  for (let i = 0; i < 5; i++)
    assert.equal((await reset(locked === "000000" ? "111111" : "000000")).status, 400);
  assert.equal((await reset(locked)).status, 400);
  await age("resetChallenge.sentAt");
  await forgot(email);
  const final = latest();
  await account("login", credentials, 200);
  assert.equal(await db.sessions.countDocuments(), 2);
  assert.equal((await reset(final)).status, 200);
  assert.equal((await reset(final)).status, 400);
  assert.equal(await db.sessions.countDocuments(), 0);
  assert.equal((await send("GET", "/auth/me")).status, 401);
  assert.equal((await post("refresh")).status, 401);
  assert.equal((await post("login", credentials)).status, 401);
  assert.equal((await account("login", { email, password }, 200)).emailVerified, true);
  assert.equal((await send("GET")).status, 200);
});

test("Google configuration pins the callback and disables incomplete setup", async t => {
  const { googleProvider } = await import("../server/google.js");
  const env = { GOOGLE_CLIENT_ID: "test", GOOGLE_CLIENT_SECRET: "fake",
    GOOGLE_REDIRECT_URI: "http://localhost:3000/api/auth/google/callback" };
  const url = new URL(googleProvider(env).authorize({ state: "state", nonce: "nonce" }));
  assert.equal(url.searchParams.get("redirect_uri"), env.GOOGLE_REDIRECT_URI);
  assert.equal(url.searchParams.get("nonce"), "nonce");
  assert.equal(googleProvider({ ...env, NODE_ENV: "production" }), null);
  assert.equal(googleProvider({ ...env, GOOGLE_REDIRECT_URI: env.GOOGLE_REDIRECT_URI + "?next=x" }), null);
  const { send } = await fixture(t);
  assert.deepEqual(await (await send("GET", "/auth/google/config")).json(), { enabled: false });
  assert.equal((await send("POST", "/auth/google/start")).status, 503);
});

test("student profile save, reload, ranges and protected fields", async t => {
  const { send, account, mailbox, credentials } = await fixture(t);
  await account("register", credentials, 201);
  assert.equal((await send("GET", "/me/profile")).status, 403);
  await send("POST", "/auth/verify-email", { code: mailbox.messages.at(-1).code });

  const get = async () => (await send("GET", "/me/profile")).json();
  assert.equal((await get()).profile.backlogCount, 0);
  assert.equal((await get()).profile.cgpa, null);

  assert.equal((await send("PUT", "/me/profile", {
    name: "Alice Student",
    college: "Example College",
    branch: "Computer Science",
    graduationYear: 2027,
    cgpa: 0,
    cgpaScale: 10,
    backlogCount: 0,
    experience: "Two internships",
    skills: ["JavaScript", "React"],
    targetRoles: ["Frontend Developer"],
    salaryRange: { min: 500000, max: 1200000, currency: "INR" },
    preferredCities: ["Bengaluru"],
    workMode: "hybrid",
    timeZone: "Asia/Kolkata",
    notificationPreferences: { email: true, jobAlerts: false, applicationReminders: true },
  })).status, 200);
  const saved = await get();
  assert.equal(saved.profile.cgpa, 0);
  assert.equal(saved.profile.backlogCount, 0);
  assert.equal(saved.profile.salaryRange.max, 1200000);
  assert.deepEqual(saved.verifiedRecords, []);

  assert.equal((await send("PUT", "/me/profile", { salaryRange: { min: 12, max: 10, currency: "INR" } })).status, 400);
  assert.equal((await send("PUT", "/me/profile", { cgpa: 11, cgpaScale: 10 })).status, 400);
  assert.equal((await send("PUT", "/me/profile", { backlogCount: -1 })).status, 400);
  assert.equal((await send("PUT", "/me/profile", { role: "admin" })).status, 400);
  assert.equal((await send("PUT", "/me/profile", { verifiedRecords: [{ degree: "fake" }] })).status, 400);
  assert.equal((await send("PUT", "/me/profile", { cgpa: null })).status, 200);
  assert.equal((await get()).profile.cgpa, null);
});

test("Google callback, explicit account linking and last-method protection", async t => {
  let params, overrides = {}, exchanges = 0;
  const provider = {
    clientId: "test-client",
    authorize(data) { params = data; return "https://provider.invalid/authorize"; },
    async exchange(code, verifier) {
      exchanges++;
      assert.equal(code, "test-code");
      assert.ok(verifier);
      return { iss: "https://accounts.google.com", aud: this.clientId, nonce: params.nonce,
        sub: "google-1", email: "Alice@example.org", email_verified: true, ...overrides };
    },
  };
  const client = await fixture(t, provider);
  const { send, db, account, credentials, mailbox } = client;
  const post = (action, body) => send("POST", "/auth/google/" + action, body);
  async function begin(action = "start") {
    const result = await post(action);
    assert.equal(result.status, 200);
    const flowCookie = result.headers.getSetCookie()[0].split(";")[0];
    const state = params.state;
    return async (query = "code=test-code", value = state) => {
      const prior = client.cookie;
      client.cookie = flowCookie;
      const response = await send("GET", "/auth/google/callback?state=" + value + "&" + query);
      client.cookie = prior;
      assert.equal(response.status, 303);
      return response;
    };
  }
  const outcome = res => res.headers.get("location");
  await t.test("mismatch, cancellation and repeated callback never exchange a code", async () => {
    const callback = await begin();
    assert.equal(outcome(await callback(undefined, "bad")), "/?google=invalid");
    assert.equal(outcome(await callback("error=access_denied")), "/?google=cancelled");
    assert.equal(outcome(await callback()), "/?google=invalid");
    assert.equal(exchanges, 0);
  });
  await t.test("reject invalid OIDC claims and redirect overrides", async () => {
    for (const patch of [{ nonce: "bad" }, { iss: "bad" }, { aud: "bad" }, { email_verified: false }]) {
      overrides = patch;
      assert.equal(outcome(await (await begin())()), "/?google=invalid");
    }
    overrides = {};
    assert.equal(outcome(await (await begin())("code=test-code&redirect_uri=bad")), "/?google=invalid");
    assert.equal(await db.users.countDocuments(), 0);
  });
  await t.test("existing email requires authenticated confirmation", async () => {
    assert.equal((await post("link")).status, 401);
    assert.equal((await post("confirm", { confirm: true })).status, 401);
    await account("register", credentials, 201);
    await send("POST", "/auth/verify-email", { code: mailbox.messages[0].code });
    const signedIn = client.cookie;
    client.cookie = "";
    const callback = await begin();
    assert.equal(outcome(await callback()), "/?google=existing");
    assert.equal((await db.users.findOne()).googleSub, undefined);
    client.cookie = signedIn;
    assert.equal(outcome(await (await begin("link"))()), "/?google=confirm");
    assert.equal((await post("confirm", {})).status, 409);
    assert.equal((await db.users.findOne()).googleSub, undefined);
    assert.equal((await post("confirm", { confirm: true })).status, 200);
    assert.equal((await db.users.findOne()).googleSub, "google-1");
    assert.equal((await post("confirm", { confirm: true })).status, 409);
    assert.equal(outcome(await (await begin())()), "/?google=signed-in");
    assert.equal(await db.users.countDocuments(), 1);
    assert.equal((await post("unlink")).status, 200);
    assert.equal((await db.users.findOne()).googleSub, undefined);
  });
  await t.test("new Google student gets a private session and cannot remove the only method", async () => {
    overrides = { email: "new@example.org", sub: "google-2" };
    const callback = await begin();
    const result = await callback();
    assert.equal(outcome(result), "/?google=signed-in");
    assert.equal(outcome(await callback()), "/?google=invalid");
    client.cookie = result.headers.getSetCookie().filter(c => /^(access|refresh)=/.test(c))
      .map(c => c.split(";")[0]).join("; ");
    const profile = await (await send("GET", "/auth/me")).json();
    assert.equal(profile.email, overrides.email);
    assert.equal(profile.role, "student");
    assert.equal(profile.googleLinked, true);
    assert.equal(profile.hasPassword, false);
    assert.equal((await send("GET")).status, 200);
    assert.equal((await post("unlink")).status, 409);
  });
});

test("student profile is private, allowlisted and preserves missing and zero values", async t => {
  const client = await fixture(t);
  const { db, send, credentials, mailbox, account } = client;
  const path = "/me/profile";
  const read = () => send("GET", path);
  const save = data => send("PUT", path, data);
  const verify = () => send("POST", "/auth/verify-email", { code: mailbox.messages.at(-1).code });
  assert.equal((await read()).status, 401);
  assert.equal((await save({})).status, 401);
  const alice = await account("register", credentials, 201);
  assert.equal((await read()).status, 403);
  assert.equal((await save({})).status, 403);
  assert.equal((await verify()).status, 200);
  const empty = await (await read()).json();
  assert.equal(empty.profile.cgpa, null);
  assert.equal(empty.profile.backlogCount, 0);
  const academic = [{ label: "CGPA", value: 8.9 }];
  await db.users.updateOne({ email: alice.email }, { $set: { verifiedRecords: academic } });
  const profile = {
    name: "Alice", college: "Institute", branch: "CS", graduationYear: 2028,
    cgpa: null, cgpaScale: 10, backlogCount: 0, experience: "Internship",
    skills: ["Java", "React"], targetRoles: ["Developer"], salaryRange: { min: 0, max: 900000, currency: "INR" }, preferredCities: ["Pune"], workMode: "hybrid",
    timeZone: "Asia/Kolkata", notificationPreferences: { email: true, jobAlerts: false, applicationReminders: true },
  };
  assert.equal((await send("PUT", path, profile, false)).status, 403);
  assert.equal((await save({ ...profile, name: " Alice " })).status, 200);
  assert.deepEqual(await (await read()).json(), { profile, verifiedRecords: academic });
  profile.cgpa = 0;
  assert.equal((await save(profile)).status, 200);
  await account("login", credentials, 200);
  assert.deepEqual(await (await read()).json(), { profile, verifiedRecords: academic });
  for (const patch of [
    { cgpa: -1 }, { cgpa: 4.1, cgpaScale: 4 }, { cgpaScale: 0 },
    { graduationYear: 2101 }, { backlogCount: -1 }, { backlogCount: 0.5 },
    { experience: -1 }, { salaryRange: { min: -1, max: 1, currency: "INR" } },
    { skills: [{}] }, { timeZone: "Invalid/Zone" }, { workMode: "Unknown" },
    { notificationPreferences: { email: "yes" } }, { notificationPreferences: { role: "admin" } }, { verifiedRecords: {} }, { emailVerified: false },
    { role: "admin" }, { ownerId: "other" }, { "studentProfile.name": "other" },
  ]) assert.equal((await save({ ...profile, ...patch })).status, 400, JSON.stringify(patch));
  const stored = await db.users.findOne({ email: alice.email });
  assert.deepEqual(stored.verifiedRecords, academic);
  assert.equal(stored.role, "student");
  assert.equal(stored.emailVerified, true);
  const session = client.cookie;
  await account("register", { ...credentials, email: "other@example.org" }, 201);
  await verify();
  assert.deepEqual(await (await read()).json(), empty);
  assert.equal((await save({ name: "Other" })).status, 200);
  client.cookie = session;
  assert.deepEqual(await (await read()).json(), { profile, verifiedRecords: academic });
});

test("session ownership, MFA enforcement and lost-device recovery", async t => {
  const { TOTP } = await import("otpauth");
  let params;
  const provider = {
    clientId: "test-client",
    authorize(p) { params = p; return "https://example.invalid"; },
    async exchange() {
      return { iss: "https://accounts.google.com", aud: this.clientId, nonce: params.nonce,
        sub: "linked", email: "alice@example.org", email_verified: true };
    },
  };
  const client = await fixture(t, provider);
  const { send, db, account, credentials, mailbox } = client;
  const security = (path = "", method = "GET", body) => send(method, "/me/security" + path, body);
  const mfa = (action, code) => security("/mfa/" + action, "POST", { code });
  const verify = code => send("POST", "/auth/mfa/verify", { code });
  const cookies = response => response.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
  assert.equal((await security()).status, 401);
  const alice = await account("register", credentials, 201);
  await send("POST", "/auth/verify-email", { code: mailbox.messages[0].code });
  const original = client.cookie;
  await account("login", credentials, 200);
  const current = client.cookie;
  const rows = (await (await security()).json()).sessions;
  assert.equal(rows.length, 2);
  assert.ok(rows.every(s => s.device && s.lastActive && !s.refreshHash));
  const path = "/sessions/" + rows.find(s => !s.current).id;
  await account("register", { email: "other@example.org", password: credentials.password }, 201);
  assert.equal((await security(path, "DELETE")).status, 404);
  client.cookie = current;
  assert.equal((await security(path, "DELETE")).status, 204);
  client.cookie = original;
  assert.equal((await security()).status, 401);
  assert.equal((await send("POST", "/auth/refresh")).status, 401);
  await account("login", credentials, 200);
  const other = client.cookie;
  client.cookie = current;
  assert.equal((await security("/sessions/others", "DELETE")).status, 204);
  client.cookie = other;
  assert.equal((await security()).status, 401);
  client.cookie = current;
  const setup = await (await mfa("setup")).json();
  assert.match(setup.qr, /^data:image\/png;base64,/);
  assert.equal((await mfa("confirm", "bad")).status, 400);
  assert.equal((await (await security()).json()).enabled, false);
  const totp = new TOTP({ secret: setup.secret });
  const code = totp.generate();
  const confirm = await mfa("confirm", code);
  assert.equal(confirm.status, 200);
  const { recoveryCodes } = await confirm.json();
  assert.equal(recoveryCodes.length, 10);
  const stored = await db.users.findOne({ email: alice.email });
  assert.ok(!JSON.stringify(stored).includes(setup.secret));
  assert.ok(!JSON.stringify(stored).includes(recoveryCodes[0]));
  assert.equal((await security()).status, 401);
  client.cookie = cookies(confirm);
  assert.equal((await (await security()).json()).enabled, true);
  await db.sessions.updateMany({ userId: stored._id }, { $set: { authenticatedAt: new Date(0) } });
  assert.equal((await mfa("disable")).status, 403);
  await send("POST", "/auth/logout");
  client.cookie = "";
  async function challenge() {
    const response = await send("POST", "/auth/login", credentials);
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { mfaRequired: true });
    client.cookie = cookies(response);
    assert.match(client.cookie, /^mfaChallenge=[a-f0-9]{64}$/);
    assert.equal((await send("GET")).status, 401);
    assert.equal((await send("GET", "/auth/me")).status, 401);
    assert.equal((await send("POST", "/auth/refresh")).status, 401);
  }
  await challenge();
  await db.mfaChallenges.updateMany({ userId: stored._id }, { $set: { expiresAt: new Date(0) } });
  assert.equal((await verify(recoveryCodes[0])).status, 400);
  await challenge();
  for (let i = 0; i < 5; i++) assert.equal((await verify("bad")).status, 400);
  assert.equal((await verify(recoveryCodes[0])).status, 400);
  await challenge();
  assert.equal((await verify(code)).status, 400);
  const next = totp.generate({ timestamp: Date.now() + 30000 });
  const signed = await verify(next);
  assert.equal(signed.status, 200);
  assert.equal((await verify(recoveryCodes[0])).status, 400);
  client.cookie = cookies(signed);
  assert.equal((await send("GET")).status, 200);
  await db.users.updateOne({ _id: stored._id }, { $set: { googleSub: "linked" } });
  const start = await send("POST", "/auth/google/start");
  client.cookie = cookies(start);
  const google = await send("GET", "/auth/google/callback?code=test&state=" + params.state);
  assert.equal(google.headers.get("location"), "/?google=mfa");
  client.cookie = cookies(google);
  assert.doesNotMatch(client.cookie, /access=|refresh=/);
  assert.equal((await send("GET")).status, 401);
  assert.equal((await verify(recoveryCodes[0])).status, 200);
  await challenge();
  assert.equal((await verify(recoveryCodes[0])).status, 400);
  const recovered = await verify(recoveryCodes[1]);
  assert.equal(recovered.status, 200);
  client.cookie = cookies(recovered);
  assert.equal((await (await security()).json()).remaining, 8);
  const disabled = await mfa("disable");
  assert.equal(disabled.status, 200);
  assert.equal((await db.users.findOne({ _id: stored._id })).mfa, undefined);
  await account("login", credentials, 200);
});

test("tracking fields validate real dates, URLs, tags and closed reasons", () => {
  for (const patch of [
    { source: 4 }, { jobUrl: "javascript:alert(1)" }, { jobUrl: "https://user:pass@example.org" },
    { appliedDate: "2027-02-29" }, { deadline: "2027-04-31" }, { firstResponseDate: "bad" },
    { appliedDate: "2028-02-10", firstResponseDate: "2028-02-09" },
    { priority: "Urgent" }, { tags: [""] }, { tags: ["a".repeat(33)] }, { tags: "test" },
    { closedReason: "Rejected" }, { stage: "Closed", closedReason: "Invalid" },
  ]) assert.ok(validate({ ...sample, ...patch }).error, JSON.stringify(patch));
  for (const closedReason of ["", "Rejected", "Withdrawn", "Other"])
    assert.ok(validate({ ...sample, stage: "Closed", closedReason }).value);
  assert.equal(isDue(sample, "2028-02-28"), false);
  assert.equal(isDue(sample, sample.followUp), true);
  assert.equal(isDue({ ...sample, followUp: "" }, sample.followUp), false);
  assert.equal(isDue({ ...sample, stage: "Closed" }, "2029-01-01"), false);
});

test("application history, competing edits and unknown legacy dates", async t => {
  const { send, db, credentials, account, mailbox } = await fixture(t);
  const actor = await account("register", credentials, 201);
  await send("POST", "/auth/verify-email", { code: mailbox.messages[0].code });
  const data = { ...sample, source: "Referral", jobUrl: "https://example.org/jobs/1",
    appliedDate: "2028-01-01", deadline: "2028-01-25", firstResponseDate: "2028-01-10",
    tags: [" React ", "React", "Campus"], priority: "High", version: 70,
    history: [{ type: "fake" }], createdAt: "1900-01-01" };
  const created = await (await send("POST", "", data)).json();
  const path = "/" + created._id;
  const read = async () => (await send("GET", path)).json();
  assert.equal(created.version, 1);
  assert.equal(created.history.length, 1);
  assert.equal(created.history[0].at, created.createdAt);
  assert.notEqual(created.createdAt, data.createdAt);
  assert.deepEqual(created.tags, ["React", "Campus"]);
  assert.equal((await send("PUT", path, sample)).status, 400);
  assert.equal((await send("DELETE", path)).status, 400);
  assert.equal((await send("PUT", path, { ...data, version: 1, priority: "bad" })).status, 400);
  async function update(version, stage, changes = {}) {
    const response = await send("PUT", path, { ...data, version, stage, ...changes });
    assert.equal(response.status, 200);
    const item = await response.json();
    assert.equal(item.version, version + 1);
    return item;
  }
  await update(1, "Interview");
  const closed = await update(2, "Closed", { closedReason: "Rejected" });
  assert.equal(isDue(closed, sample.followUp), false);
  const reopened = await update(3, "Interview");
  assert.equal(reopened.closedReason, "");
  assert.equal(isDue(reopened, sample.followUp), true);
  await update(4, "Interview", { notes: "New notes" });
  const saved = await read();
  assert.equal(saved.notes, "New notes");
  assert.equal(saved.version, 5);
  assert.equal(saved.source, data.source);
  assert.equal(saved.firstResponseDate, data.firstResponseDate);
  assert.deepEqual(saved.history.map(h => [h.type, h.from, h.to, h.version]), [
    ["created", null, "Applied", 1], ["stageChanged", "Applied", "Interview", 2],
    ["stageChanged", "Interview", "Closed", 3], ["stageChanged", "Closed", "Interview", 4],
  ]);
  assert.equal(saved.history[2].closedReason, "Rejected");
  assert.ok(saved.history.every(h => h.actorId === actor.id && Number.isFinite(Date.parse(h.at))));
  assert.equal((await send("DELETE", path, { version: 4 })).status, 409);
  assert.equal((await send("PUT", path, { ...sample, version: 4 })).status, 409);
  assert.deepEqual(await read(), saved);
  const race = await Promise.all(["Offer", "Screening"].map(stage =>
    send("PUT", path, { ...data, version: 5, stage })));
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  const winner = await read();
  assert.equal(winner.version, 6);
  assert.equal(winner.history.length, 5);
  assert.equal(winner.history.at(-1).to, winner.stage);
  assert.equal(winner.history.at(-1).at, winner.updatedAt);

  const { _id: ownerId } = await db.users.findOne({ email: actor.email });
  const { insertedId } = await db.applications.insertOne({ ...sample, ownerId, updatedAt: new Date() });
  const legacyPath = "/" + insertedId;
  const legacy = await (await send("GET", legacyPath)).json();
  assert.equal(legacy.version, 0);
  assert.deepEqual(legacy.history, []);
  const edited = await (await send("PUT", legacyPath, { ...sample, notes: "Legacy", version: 0 })).json();
  assert.equal(edited.createdAt, undefined);
  assert.equal(edited.appliedDate, "");
  assert.equal(edited.firstResponseDate, "");
  assert.deepEqual(edited.history, []);
  const moved = await (await send("PUT", legacyPath, { ...sample, version: 1, stage: "Offer" })).json();
  assert.equal(moved.history.length, 1);
  assert.equal(moved.history[0].type, "stageChanged");
});

test("search URLs round-trip and Total applications resets every control", async () => {
  const { defaults, metricSearch, readSearch, searchParams } = await import("../search.js");
  const filters = { ...defaults, q: "C++ & [a]?", source: "Jobs", tags: "one,two",
    stage: "Interview", priority: "High", due: "now", page: "2", limit: "5",
    sort: "company", order: "asc", dateField: "deadline", from: "2028-01-01", to: "2028-01-02" };
  assert.deepEqual(readSearch(searchParams(filters).toString()), filters);
  assert.equal(searchParams(metricSearch("All stages")).toString(), "");
  assert.deepEqual(metricSearch("All stages"), defaults);
  assert.deepEqual(metricSearch("Due now"), { ...defaults, due: "now" });
});

test("server search isolates owners, paginates tied dates and keeps dashboard counts global", async t => {
  const { db, account, credentials, send, mailbox } = await fixture(t);
  const today = "2028-02-29";
  const query = params => send("GET", "?" + new URLSearchParams({ today, ...params }));
  const read = async params => {
    const response = await query(params);
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.equal((await query({})).status, 401);
  const alice = await account("register", credentials, 201);
  assert.equal((await query({})).status, 403);
  await send("POST", "/auth/verify-email", { code: mailbox.messages[0].code });
  const { _id: ownerId } = await db.users.findOne({ email: alice.email });
  const base = { ownerId, company: "A+B [Labs].*", role: "C++ Developer", source: "Job.Board",
    updatedAt: new Date("2028-02-20"), stage: "Interview", priority: "High",
    tags: ["C++", "Remote"], followUp: today, appliedDate: "2028-02-01" };
  const inserted = await db.applications.insertMany([
    base, { ...base, stage: "Closed" },
    { ...base, stage: "Offer", company: "Other", tags: ["Remote"], followUp: "2028-03-01" },
    { ...base, stage: "Applied", followUp: "", appliedDate: "", priority: "Low" },
    { ...base, company: "Different", source: "JobXBoard", followUp: "2028-02-28" },
    { ...base, ownerId: null }, { ...base, ownerId: "another-owner" },
  ]);
  const ids = Object.values(inserted.insertedIds).map(String);
  const first = await read({ limit: 2 });
  const second = await read({ limit: 2, page: 2 });
  const last = await read({ limit: 2, page: 3 });
  assert.deepEqual([...first.items, ...second.items, ...last.items].map(r => r._id), ids.slice(0, 5).reverse());
  assert.deepEqual(second, await read({ limit: 2, page: 2 }));
  assert.equal(second.total, 5);
  assert.deepEqual(first.counts, { total: 5, interviews: 2, offers: 1, dueNow: 2 });
  assert.deepEqual(second.counts, first.counts);
  assert.equal((await read({ q: "[Labs].*" })).total, 3);
  assert.equal((await read({ q: "c++" })).total, 5);
  assert.equal((await read({ q: ".*" })).total, 3);
  const combined = await read({ q: "a+b", stage: "Interview", priority: "High", tags: "c++,remote",
    source: "job.board", from: "2028-02-01", to: "2028-02-01", due: "now" });
  assert.equal(combined.total, 1);
  assert.equal(combined.items[0]._id, ids[0]);
  assert.deepEqual(combined.counts, first.counts);
  assert.equal((await read({ to: today })).total, 4);
  assert.equal((await read({ due: "now", today: "2028-02-28" })).total, 1);
  assert.equal((await read({ due: "upcoming" })).total, 1);
  assert.equal((await read({ due: "none" })).total, 1);
  assert.equal((await read({ dateField: "followUp", from: today, to: today, due: "now" })).total, 1);
  const empty = await read({ stage: "Closed", due: "now" });
  assert.deepEqual(empty.items, []);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.counts, first.counts);
  assert.equal((await read({ sort: "priority", order: "asc" })).items[0]._id, ids[3]);
  for (const bad of [{ sort: "ownerId" }, { sort: "constructor" }, { dateField: "$where" },
    { ownerId: "other" }, { order: "bad" }, { page: 0 }, { limit: 101 }, { stage: "bad" },
    { from: "2027-02-29" }, { from: today, to: "2028-01-01" }, { due: "bad" }])
    assert.equal((await query(bad)).status, 400, JSON.stringify(bad));
  assert.ok(Array.isArray(await (await send("GET")).json()));
});

test("board fetches every matching batch independently of the list page", async () => {
  const { loadBoard } = await import("../src/board.js");
  const calls = [];
  const result = await loadBoard(async path => {
    const url = new URL(path, "http://localhost/");
    const page = Number(url.searchParams.get("page"));
    assert.equal(url.searchParams.get("limit"), "100");
    assert.equal(url.searchParams.get("q"), "C++");
    assert.equal(url.searchParams.get("due"), "now");
    calls.push(page);
    const items = Array.from({ length: page === 3 ? 1 : 100 }, (_, i) =>
      ({ _id: (page - 1) * 100 + i, stage: page === 3 ? "Interview" : "Applied" }));
    return { items, total: 201, page, limit: 100, counts: { total: 250 } };
  }, "applications?q=C%2B%2B&due=now&page=7&limit=5");
  assert.deepEqual(calls, [1, 2, 3]);
  assert.equal(result.items.length, 201);
  assert.equal(result.items.at(-1).stage, "Interview");
  assert.equal(result.counts.total, 250);
});

test("cancelled and unchanged drops do nothing, network failure restores the card", async () => {
  const { moveCard } = await import("../src/board.js");
  const item = { ...sample, _id: "test", version: 8, priority: "High", notes: "Keep" };
  const changes = [];
  const preview = value => changes.push(value);
  let requests = 0;
  const fail = async () => { requests++; throw Error("Offline"); };
  for (const destination of [null, undefined, "Applied", "invalid"])
    assert.equal(await moveCard(fail, item, destination, preview), null);
  assert.equal(requests, 0);
  assert.deepEqual(changes, []);
  await assert.rejects(moveCard(fail, item, "Interview", preview), /Offline/);
  assert.equal(requests, 1);
  assert.equal(changes[0].stage, "Interview");
  assert.equal(changes[1], item);
});

test("board and keyboard stage choices share version checks and atomic timeline updates", async t => {
  const { moveCard } = await import("../src/board.js");
  const { send, account, credentials, mailbox } = await fixture(t);
  const user = await account("register", credentials, 201);
  await send("POST", "/auth/verify-email", { code: mailbox.messages[0].code });
  const card = await (await send("POST", "", { ...sample, notes: "Keep", tags: ["Campus"], priority: "High" })).json();
  const request = async (method, id, body) => {
    const response = await send(method, "/" + id, body);
    const data = await response.json();
    if (!response.ok) throw Object.assign(Error(data.error), { status: response.status });
    return data;
  };
  const preview = [];
  const show = row => preview.push(row.stage);
  const update = await moveCard(request, card, "Interview", show);
  assert.deepEqual(preview, ["Interview"]);
  assert.equal(update.version, 2);
  await assert.rejects(moveCard(request, card, "Offer", show), { status: 409 });
  assert.deepEqual(preview, ["Interview", "Offer", "Applied"]);
  const saved = await request("GET", card._id);
  assert.equal(saved.stage, "Interview");
  assert.equal(saved.notes, "Keep");
  assert.equal(saved.priority, "High");
  assert.deepEqual(saved.tags, ["Campus"]);
  assert.deepEqual(saved.history.filter(h => h.type === "stageChanged").map(h =>
    [h.from, h.to, h.actorId, h.version]), [["Applied", "Interview", user.id, 2]]);
  const closed = await moveCard(request, saved, "Closed", show);
  assert.equal(isDue(closed, sample.followUp), false);
  assert.equal(closed.followUp, sample.followUp);
  const reopened = await moveCard(request, closed, "Applied", show);
  assert.equal(isDue(reopened, sample.followUp), true);
});

test("canonical job URLs retain job identifiers and remove only known tracking parameters", async () => {
  const { canonicalJobUrl, matches, identity } = await import("../server/duplicates.js");
  const url = "https://Jobs.Example.org/open/?utm_source=campus&jobId=42&ref=abc&gclid=x";
  assert.equal(canonicalJobUrl(url), "https://jobs.example.org/open?jobId=42&ref=abc");
  const a = identity({ ...sample, jobUrl: url });
  assert.ok(matches(a, identity({ ...sample, jobUrl: "https://jobs.example.org/open?ref=abc&jobId=42&FBCLID=x" })));
  assert.ok(!matches(a, identity({ ...sample, jobUrl: url.replace("42", "43") })));
  assert.notEqual(canonicalJobUrl("https://example.org/#/jobs/1"), canonicalJobUrl("https://example.org/#/jobs/2"));
  assert.ok(validate({ ...sample, requisitionId: 123 }).error);
  assert.ok(validate({ ...sample, requisitionId: "x".repeat(101) }).error);
});

test("duplicate checks, explicit repeats and concurrent idempotency are owner scoped", async t => {
  const { db, credentials, account, mailbox, send } = await fixture(t);
  const check = data => send("POST", "/check-duplicate", data);
  const write = (data, key, path = "") => send(path ? "PUT" : "POST", path, data, true, key);
  const register = async email => {
    const user = await account("register", { ...credentials, email }, 201);
    await send("POST", "/auth/verify-email", { code: mailbox.messages.at(-1).code });
    return user;
  };
  assert.equal((await check(sample)).status, 401);
  const alice = await register("alice@example.org");
  const first = { ...sample, company: "Orbit   Group", requisitionId: "ENG-01",
    jobUrl: "https://jobs.example.org/apply?job=1&utm_campaign=a", notes: "private" };
  const key = crypto.randomUUID();
  const retries = await Promise.all(Array.from({ length: 8 }, () => write(first, key)));
  const results = await Promise.all(retries.map(r => r.json()));
  assert.ok(retries.every(r => r.status === 201));
  assert.equal(new Set(results.map(r => r._id)).size, 1);
  assert.equal(await db.applications.countDocuments(), 1);
  const app = results[0];
  assert.equal(app.createRequest, undefined);
  assert.equal(app.duplicatePair, undefined);
  assert.equal((await write({ ...first, notes: "changed" }, key)).status, 409);
  const same = { ...first, company: " orbit GROUP ", role: "DEVELOPER", requisitionId: "eng-01" };
  const warning = await (await check(same)).json();
  assert.equal(warning.duplicate._id, app._id);
  assert.equal(warning.duplicate.notes, undefined);
  assert.equal((await (await check({ ...same, excludeId: app._id })).json()).duplicate, null);
  const second = { ...same, requisitionId: "ENG-02" };
  assert.equal((await (await check(second)).json()).duplicate, null);
  const other = await (await write(second, "second")).json();
  assert.ok(other._id);
  const blocked = await write(same, "repeat");
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, "DUPLICATE");
  assert.equal((await write({ ...same, saveAnyway: "yes" }, "repeat")).status, 400);
  const repeats = await Promise.all([1, 2].map(() => write({ ...same, saveAnyway: true }, "repeat")));
  assert.ok(repeats.every(r => r.status === 201));
  assert.equal(await db.applications.countDocuments(), 3);
  const edit = { ...same, version: 1, stage: "Interview" };
  const path = "/" + other._id;
  assert.equal((await write(edit, "edit", path)).status, 409);
  const edited = await Promise.all([1, 2, 3].map(() => write({ ...edit, saveAnyway: true }, "edit", path)));
  assert.ok(edited.every(r => r.status === 200));
  const updated = await (await send("GET", path)).json();
  assert.equal(updated.version, 2);
  assert.equal(updated.history.length, 2);
  assert.equal((await write({ ...edit, version: 2, notes: "still editable" }, "notes", path)).status, 200);
  assert.equal((await write({ ...edit, saveAnyway: true }, "stale", path)).status, 409);
  const { _id: ownerId } = await db.users.findOne({ email: alice.email });
  await db.applications.insertOne({ ...sample, ownerId });
  assert.ok((await (await check({ ...sample, company: "ORBIT" })).json()).duplicate);
  await register("bob@example.org");
  assert.equal((await (await check({ ...same, ownerId: alice.id })).json()).duplicate, null);
  assert.equal((await check({ ...same, excludeId: app._id })).status, 404);
  assert.equal((await write(edit, "edit", path)).status, 404);
  const own = await write(first, key);
  assert.equal(own.status, 201);
  assert.notEqual((await own.json())._id, app._id);
});

test("analytics scopes cohorts, counts distinct milestones and distinguishes interview outcomes", async t => {
  const { db, account, send, credentials, mailbox } = await fixture(t);
  const get = (suffix = "") => send("GET", "/analytics" + suffix);
  assert.equal((await get()).status, 401);
  const user = await account("register", credentials, 201);
  assert.equal((await get()).status, 403);
  await send("POST", "/auth/verify-email", { code: mailbox.messages[0].code });
  const { _id: ownerId } = await db.users.findOne({ email: user.email });
  const empty = await (await get()).json();
  assert.equal(empty.summary.applications, 0);
  assert.equal(empty.summary.interviewRate, null);
  assert.equal(empty.summary.meanDays, null);
  for (const query of ["?from=2027-02-29", "?from=2028-01-02&to=2028-01-01",
    "?ownerId=other", "?to=2028-01-01&to=2028-02-02"])
    assert.equal((await get(query)).status, 400);

  function events(...stages) {
    return stages.map((to, i) => ({ type: i ? "stageChanged" : "created", from: stages[i-1] || null, to }));
  }
  const base = { ownerId, company: "Orbit", source: "Campus", role: "Developer",
    appliedDate: "2028-01-01", stage: "Applied", history: events("Applied") };
  await db.applications.insertMany([
    { ...base, stage: "Closed", closedReason: "Rejected", interviewStatus: "Attended",
      firstResponseDate: "2028-01-01", history: events("Applied", "Interview", "Offer", "Interview", "Offer", "Closed") },
    { ...base, stage: "Offer", firstResponseDate: "2028-01-05", history: events("Applied", "Interview", "Offer") },
    { ...base, stage: "Interview", interviewStatus: "Scheduled", history: events("Applied", "Interview") },
    { ...base, stage: "Interview", history: [] },
    { ...base, stage: "Screening", history: events("Applied", "Screening") },
    ...Array.from({length: 5}, () => ({ ...base, appliedDate: "2028-02-29", company: "Other", source: "" })),
    { ...base, appliedDate: "", stage: "Offer" }, { ...base, appliedDate: null },
    { ...base, appliedDate: "2027-02-29" }, { ...base, ownerId: null, company: "Unassigned" },
    { ...base, ownerId: "someone-else", company: "Private" },
  ]);
  const data = await (await get()).json();
  assert.equal(data.undated, 3);
  assert.deepEqual(data.summary, {
    applications: 10, shortlisted: 5, interviews: 4, offers: 2, scheduled: 1, attended: 1,
    missingHistory: 1, meanDays: 2, responses: 2, shortlistRate: 50, interviewRate: 40, offerRate: 20,
  });
  assert.deepEqual(data.monthly, [{ label: "2028-01", count: 5 }, { label: "2028-02", count: 5 }]);
  assert.equal(data.stageMix.find(row => row.label === "Interview").count, 2);
  assert.deepEqual(data.closedReasons, [{ label: "Rejected", count: 1 }]);
  assert.equal(data.companies.length, 2);
  assert.equal(data.companies.find(row => row.label === "Orbit").offers, 2);
  assert.equal(data.sources.find(row => row.label === "Campus").interviews, 4);
  const filtered = await (await get("?from=2028-02-29&to=2028-02-29")).json();
  assert.equal(filtered.summary.applications, 5);
  assert.equal(filtered.summary.meanDays, null);
  assert.equal(filtered.summary.interviewRate, 0);
  assert.equal(filtered.sources[0].label, "");
  assert.equal((await (await get("?to=2027-12-31")).json()).summary.applications, 0);
  assert.equal((await send("POST", "", { ...sample, interviewStatus: "maybe" })).status, 400);
  const created = await (await send("POST", "", { ...sample, company: "Demo", appliedDate: "2028-03-01",
    interviewStatus: "Scheduled" })).json();
  assert.equal(created.interviewStatus, "Scheduled");
  const updated = await send("PUT", "/" + created._id, { ...created, interviewStatus: "Attended" });
  assert.equal(updated.status, 200);
  const march = await (await get("?from=2028-03-01")).json();
  assert.equal(march.summary.attended, 1);
  assert.equal(march.summary.scheduled, 0);
  assert.equal(march.summary.interviews, 1);
});

test("goals use Kolkata midnight, Monday weeks and actual applied dates", async () => {
  const { progress } = await import("../server/goals.js");
  const rows = [
    { appliedDate: "2026-01-03" },
    { appliedDate: "2026-01-04", createdAt: new Date("2026-01-04T18:29:59Z") },
    { appliedDate: "2026-01-05", editTimes: [new Date("2026-01-04T18:30:00Z")] },
    { appliedDate: "2026-01-06" }, {}, { appliedDate: "2026-02-30" }
  ];
  const at = time => progress(rows, { daily: 1, weekly: 2 }, "Asia/Kolkata", new Date("2026-01-04T" + time + "Z"));
  const sunday = await at("18:29:59");
  assert.equal(sunday.weekly, 2);
  assert.equal(sunday.streak, 2);
  const monday = await at("18:30:00");
  assert.equal(monday.monday, "2026-01-05");
  assert.equal(monday.weekly, 1);
  assert.equal(monday.daily, 1);
  assert.equal(monday.streak, 3);
  assert.deepEqual(monday.days.slice(-2), [
    { date: "2026-01-04", created: 1, edits: 0 },
    { date: "2026-01-05", created: 0, edits: 1 }
  ]);
});

test("goals isolate students, persist changes and count each committed edit once", async t => {
  const { send, credentials, account, mailbox, db } = await fixture(t);
  assert.equal((await send("GET", "/goals")).status, 401);
  await account("register", credentials, 201);
  assert.equal((await send("GET", "/goals/summary")).status, 403);
  await send("POST", "/auth/verify-email", { code: mailbox.messages[0].code });
  const get = async (path = "/goals") => (await send("GET", path)).json();
  const empty = await get();
  assert.equal(empty.days.length, 365);
  assert.equal(empty.streak, 0);
  assert.ok(empty.days.every(d => !d.created && !d.edits));
  const data = { ...sample, appliedDate: empty.today };
  await db.applications.insertOne({ ...data, ownerId: "foreign", createdAt: new Date() });
  const item = await (await send("POST", "", data)).json();
  const path = "/" + item._id;
  const key = crypto.randomUUID();
  const edit = { ...data, notes: "first", version: 1 };
  for (let i = 0; i < 2; i++) assert.equal((await send("PUT", path, edit, true, key)).status, 200);
  assert.equal((await send("PUT", path, { ...data, notes: "second", version: 2 })).status, 200);
  assert.equal((await send("PUT", path, { ...data, stage: "Interview", version: 3 })).status, 200);
  assert.equal((await send("PUT", path, edit)).status, 409);
  const result = await get();
  assert.equal(result.streak, 1);
  assert.deepEqual(result.days.at(-1), { date: empty.today, created: 1, edits: 3 });
  const saved = await get(path);
  assert.equal(saved.history.length, 2);
  assert.equal(saved.editTimes, undefined);
  const targets = { daily: 2, weekly: 8 };
  for (const daily of [0, 1.5, "1", 101])
    assert.equal((await send("PUT", "/goals", { ...targets, daily })).status, 400);
  assert.equal((await send("PUT", "/goals", { ...targets, ownerId: "foreign" })).status, 400);
  assert.equal((await send("PUT", "/goals", targets, false)).status, 403);
  assert.equal((await send("PUT", "/goals", targets)).status, 200);
  assert.equal((await get()).streak, 0);
  const summary = await get("/goals/summary/");
  assert.deepEqual(summary.targets, targets);
  assert.equal(summary.dailyRemaining, 1);
  assert.equal(summary.weeklyRemaining, 7);
  assert.equal(summary.days, undefined);
});

test("exports share private filters across pages and preserve literal text, dates and opt-in INR", async t => {
  const { default: ExcelJS } = await import("exceljs");
  const client = await fixture(t);
  const { db, credentials, send, account, mailbox } = client;
  const get = path => send("GET", "/exports/" + path);
  assert.equal((await get("applications/pdf")).status, 401);
  await account("register", credentials, 201);
  assert.equal((await get("analytics/xlsx")).status, 403);
  const verify = () => send("POST", "/auth/verify-email", { code: mailbox.messages.at(-1).code });
  await verify();
  const alice = client.cookie;
  const { _id: ownerId } = await db.users.findOne({});
  const data = { ...sample, appliedDate: "2028-02-12", notes: "private-123", stage: "Interview",
    role: "Developer ".repeat(10), company: "=SUM(A1:A2)", ownerId };
  await db.applications.insertMany([...Array.from({ length: 33 }, () => ({ ...data })),
    { ...data, appliedDate: "2027-12-31", stage: "Closed" }, { ...data, ownerId: null }]);
  await db.users.updateOne({ _id: ownerId }, { $set: { "profile.salaryRange": { min: 450000, max: 890000, currency: "INR" } } });
  await account("register", { ...credentials, email: "bob@example.org" }, 201);
  await verify();
  assert.equal((await get("applications/pdf")).status, 400);
  assert.equal((await send("POST", "", { ...sample, company: "Foreign", appliedDate: data.appliedDate, stage: "Interview" })).status, 201);
  async function open(path) {
    const res = await get(path);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition"), /attachment/);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await res.arrayBuffer());
    return book;
  }
  assert.equal((await open("applications/xlsx")).getWorksheet("Applications").rowCount, 2);
  client.cookie = alice;
  const query = "?page=2&limit=5&due=now&today=2028-03-01&sort=role";
  const { total } = await (await send("GET", query)).json();
  assert.equal(total, 33);
  const workbook = await open("applications/xlsx" + query);
  const sheet = workbook.getWorksheet("Applications");
  assert.equal(sheet.rowCount - 1, total);
  assert.equal(sheet.getCell("A2").type, ExcelJS.ValueType.String);
  assert.equal(sheet.getCell("A2").value, data.company);
  assert.ok(sheet.getCell("B2").alignment.wrapText);
  assert.equal(sheet.getCell("D2").value.toISOString().slice(0,10), data.appliedDate);
  assert.equal(workbook.getWorksheet("Summary").getCell("B2").value, total);
  assert.doesNotMatch(JSON.stringify(workbook.model), /private-123|Foreign|450000/);
  const report = await open("analytics/xlsx?from=2028-01-01&salary=1");
  const summary = report.getWorksheet("Summary");
  assert.equal(summary.getCell("B2").value, total);
  assert.equal(summary.lastRow.getCell(2).value, 890000);
  assert.match(summary.lastRow.getCell(2).numFmt, /INR/);
  assert.equal(report.getWorksheet("Companies").getCell("A2").value, data.company);
  for (const path of ["applications/pdf" + query, "analytics/pdf?from=2028-01-01"]) {
    const response = await get(path);
    assert.equal(response.status, 200);
    const pdf = Buffer.from(await response.arrayBuffer()).toString("latin1");
    assert.match(pdf, /^%PDF-/);
    assert.ok(pdf.match(/\/Type \/Page\b/g).length >= 2);
  }
  assert.equal((await get("applications/xlsx?ownerId=other")).status, 400);
  await db.applications.insertMany(Array.from({ length: 970 }, () => ({ ...data })));
  assert.equal((await get("applications/pdf")).status, 413);
  assert.equal((await get("analytics/xlsx")).status, 413);
});

test("interviews enforce private links, UTC overlap rules, rescheduling and attendance", async t => {
  const client = await fixture(t);
  const { send, account, db, credentials, mailbox } = client;
  const list = () => send("GET", "/interviews");
  const create = data => send("POST", "/interviews", data);
  const verify = () => send("POST", "/auth/verify-email", { code: mailbox.messages.at(-1).code });
  assert.equal((await list()).status, 401);
  await account("register", credentials, 201);
  assert.equal((await list()).status, 403);
  await verify();
  const alice = client.cookie;
  const application = await (await send("POST", "", sample)).json();
  const base = { applicationId: application._id, round: "Technical", timeZone: "Asia/Kolkata",
    start: "2027-01-12T10:00", end: "2027-01-12T11:00", notes: "Private",
    meetingLink: "https://example.invalid/meeting" };
  for (const patch of [{ end: base.start }, { end: "2027-01-12T09:00" },
    { timeZone: "Missing/Zone" }, { meetingLink: "javascript:alert(1)" },
    { meetingLink: "https://user:secret@example.invalid" }, { meetingLink: "http://example.invalid" },
    { timeZone: "America/New_York", start: "2026-03-08T02:30", end: "2026-03-08T04:00" },
    { timeZone: "America/New_York", start: "2026-11-01T01:30", end: "2026-11-01T03:00" },
    { ownerId: "spoofed" }, { round: " " }])
    assert.equal((await create({ ...base, ...patch })).status, 400, JSON.stringify(patch));
  assert.equal((await send("POST", "/interviews", base, false)).status, 403);
  const first = await (await create(base)).json();
  assert.equal(first.start, "2027-01-12T04:30:00.000Z");
  const stored = await db.interviews.findOne({});
  assert.ok(stored.start instanceof Date && stored.end instanceof Date);
  assert.equal(stored.timeZone, base.timeZone);
  const path = "/interviews/" + first._id;
  const adjacent = { ...base, start: base.end, end: "2027-01-12T12:00" };
  assert.equal((await create(adjacent)).status, 201);
  const clash = { ...base, timeZone: "UTC", start: "2027-01-12T05:00", end: "2027-01-12T05:20" };
  const warning = await create(clash);
  assert.equal(warning.status, 409);
  assert.equal((await warning.json()).code, "OVERLAP");
  const extra = await (await create({ ...clash, allowOverlap: true })).json();
  assert.equal((await send("PATCH", "/interviews/" + extra._id, { status: "Cancelled", version: 1 })).status, 200);
  assert.equal((await (await list()).json()).items.length, 2);
  await account("register", { ...credentials, email: "bob@example.org" }, 201);
  await verify();
  const other = await (await send("POST", "", sample)).json();
  assert.equal((await create(base)).status, 404);
  assert.equal((await send("PUT", path, { ...base, version: 1 })).status, 404);
  assert.equal((await send("PATCH", path, { status: "Cancelled", version: 1 })).status, 404);
  assert.equal((await (await list()).json()).items.length, 0);
  assert.equal((await create({ ...base, applicationId: other._id })).status, 201);
  client.cookie = alice;
  assert.equal((await send("PUT", path, { ...adjacent, version: 1 })).status, 409);
  const moved = await (await send("PUT", path, { ...clash, version: 1 })).json();
  assert.equal(moved.start, "2027-01-12T05:00:00.000Z");
  assert.equal(moved.timeZone, "UTC");
  assert.equal((await send("PATCH", path, { status: "Cancelled", version: 1 })).status, 409);
  const attended = await (await send("PUT", path, { ...clash, version: 2, markAttended: true, outcome: "Passed" })).json();
  assert.equal(attended.status, "Attended");
  assert.equal(attended.outcome, "Passed");
  assert.equal((await send("PATCH", path, { status: "Cancelled", version: 3 })).status, 400);
  assert.equal((await send("DELETE", "/" + application._id, { version: 2 })).status, 204);
  assert.equal((await (await list()).json()).items.length, 0);
});

test("Calendar consent, durable reconciliation, retries, expiry, isolation and disconnect", async t => {
  const remote = new Map(), calls = [];
  let state, loseResponse = true, failure;
  const error = (status, reason) => Object.assign(Error("provider"), { response: { status, data: { error: reason } } });
  const provider = {
    key: Buffer.alloc(32, 7),
    authorize(params) { state = params.state; return "https://calendar.invalid/consent"; },
    async exchange(code, verifier, nonce) {
      assert.equal(code, "approved");
      assert.ok(verifier && nonce);
      return { subject: "test-account", refresh: "private-refresh-token" };
    },
    async send(token, method, id, data) {
      assert.equal(token, "private-refresh-token");
      calls.push(method);
      if (failure) throw failure;
      if (method === "POST") {
        if (remote.has(id)) throw error(409);
        assert.equal(data.id, id);
        remote.set(id, data);
        if (loseResponse) { loseResponse = false; throw error(503); }
      } else {
        if (!remote.has(id)) throw error(404);
        if (method === "DELETE") remote.delete(id);
        else remote.set(id, data);
      }
    },
  };
  const client = await fixture(t, null, provider);
  const { account, credentials, send, db, mailbox } = client;
  const run = () => runCalendarJob(db, provider);
  const status = async () => (await send("GET", "/calendar")).json();
  const action = name => send("POST", "/calendar/" + name);
  async function consent() {
    const response = await action("connect");
    assert.equal(response.status, 200);
    const prior = client.cookie;
    client.cookie = response.headers.getSetCookie()[0].split(";")[0];
    const callback = async value => (await send("GET", "/auth/calendar/callback?code=approved&state=" + value)).headers.get("location");
    assert.equal(await callback("wrong"), "/?calendar=invalid");
    assert.equal(await callback(state), "/?calendar=connected");
    assert.equal(await callback(state), "/?calendar=invalid");
    client.cookie = prior;
  }
  assert.equal((await action("connect")).status, 401);
  await account("register", credentials, 201);
  assert.equal((await action("connect")).status, 403);
  await send("POST", "/auth/verify-email", { code: mailbox.messages.at(-1).code });
  assert.equal((await send("POST", "/calendar/connect", {}, false)).status, 403);
  const app = await (await send("POST", "", sample)).json();
  const body = { applicationId: app._id, round: "Panel", start: "2027-01-12T10:00", end: "2027-01-12T11:00",
    timeZone: "Asia/Kolkata", notes: "private notes", outcome: "private outcome" };
  const create = async () => (await send("POST", "/interviews", body)).json();
  const item = await create();
  const path = "/interviews/" + item._id;
  assert.equal(await run(), false);
  await consent();
  assert.doesNotMatch(JSON.stringify(await db.users.findOne({})), /private-refresh-token/);
  assert.equal((await status()).jobs[0].state, "pending");
  assert.deepEqual((await Promise.all([run(), run()])).sort(), [false, true]);
  assert.equal(remote.size, 1);
  assert.equal(await run(), false);
  await db.interviews.updateOne({}, { $set: { "sync.next": new Date(0) } });
  await run();
  assert.equal((await status()).jobs[0].state, "synced");
  const { externalEventId: id } = await db.interviews.findOne({});
  assert.doesNotMatch(JSON.stringify(remote.get(id)), /private notes|private outcome/);
  assert.equal(remote.get(id).start.dateTime, "2027-01-12T04:30:00.000Z");
  assert.equal((await send("PUT", path, { ...body, version: 1, timeZone: "UTC" })).status, 200);
  failure = error(400, "invalid_grant");
  await run();
  assert.equal((await status()).expired, true);
  assert.equal((await status()).jobs[0].state, "failed");
  assert.equal((await action("retry")).status, 409);
  await consent();
  failure = error(403, "forbidden");
  await run();
  assert.equal((await status()).jobs[0].state, "failed");
  const alice = client.cookie;
  await account("register", { ...credentials, email: "bob@example.org" }, 201);
  await send("POST", "/auth/verify-email", { code: mailbox.messages.at(-1).code });
  assert.deepEqual((await status()).jobs, []);
  assert.equal((await action("retry")).status, 409);
  client.cookie = alice;
  failure = null;
  assert.equal((await action("retry")).status, 204);
  await run();
  assert.equal(remote.size, 1);
  assert.equal(remote.get(id).start.dateTime, "2027-01-12T10:00:00.000Z");
  assert.equal((await send("PATCH", path, { version: 2, status: "Cancelled" })).status, 200);
  await run();
  assert.equal(remote.size, 0);
  await db.interviews.updateOne({}, { $set: { "sync.state": "pending" } });
  await run();
  assert.equal((await status()).jobs[0].state, "synced");
  assert.equal(calls.filter(c => c === "POST").length, 1);
  const next = await create();
  await run();
  assert.equal(remote.size, 1);
  // A missing local acknowledgement must reconcile the same remote ID on 409.
  await db.interviews.updateOne({ status: "Scheduled" }, {
    $unset: { externalEventId: "" }, $set: { "sync.state": "pending" },
  });
  await run();
  assert.deepEqual(calls.slice(-2), ["POST", "PATCH"]);
  assert.equal(remote.size, 1);
  await send("PATCH", "/interviews/" + next._id, { version: 1, status: "Cancelled" });
  assert.equal((await action("disconnect")).status, 204);
  assert.equal(await run(), false);
  assert.equal(remote.size, 1);
  assert.equal(await db.users.countDocuments({ calendar: { $exists: true } }), 0);
});

test("Calendar uses its own pinned consent URL and offline event scope", async () => {
  const { calendarGoogle } = await import("../server/calendarGoogle.js");
  const options = { GOOGLE_CLIENT_ID: "test", GOOGLE_CLIENT_SECRET: "fake",
    GOOGLE_CALENDAR_REDIRECT_URI: "https://example.invalid/api/auth/calendar/callback" };
  assert.equal(calendarGoogle(options), null);
  options.CALENDAR_ENCRYPTION_KEY = "aa".repeat(32);
  const url = new URL(calendarGoogle(options).authorize({ state: "test", nonce: "test" }));
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("redirect_uri"), options.GOOGLE_CALENDAR_REDIRECT_URI);
  assert.match(url.searchParams.get("scope"), /calendar.events.owned/);
  assert.match(url.searchParams.get("prompt"), /consent/);
  assert.equal(calendarGoogle({ ...options, GOOGLE_CALENDAR_REDIRECT_URI:
    "https://example.invalid/api/auth/google/callback" }), null);
});

async function remindersFixture(t) {
  const client = await fixture(t);
  const { account, credentials, mailbox, send, db } = client;
  const path = "/me/reminders";
  const read = async () => (await send("GET", path)).json();
  assert.equal((await send("GET", path)).status, 401);
  await account("register", credentials, 201);
  assert.equal((await send("GET", path)).status, 403);
  await send("POST", "/auth/verify-email", { code: mailbox.messages[0].code });
  const { settings } = await read();
  assert.equal(settings.enabled, false);
  const prefs = { ...settings, enabled: true, timeZone: "Asia/Kolkata", daily: false, weekly: false };
  const set = (patch = {}) => send("PUT", path, { ...prefs, ...patch });
  let time = new Date("2027-01-04T03:00:00Z"); // Monday 08:30 in Kolkata
  const clock = () => new Date(time);
  const advance = minutes => { time = new Date(+time + minutes * 60000); };
  const delivery = fakeMailbox();
  const worker = (transport = delivery) => scheduler(db, transport, clock);
  return { ...client, set, read, advance, delivery, worker };
}

test("reminders validate preferences, deduplicate both channels across workers and recover expired leases", async t => {
  const { read, set, send, account, mailbox, credentials, db, delivery, advance, worker } = await remindersFixture(t);
  const jobs = db.reminderJobs;
  for (const patch of [{ timeZone: "Mars/Here" }, { leadMinutes: -1 }, { leadMinutes: 1.5 },
    { quietStart: "24:30" }, { email: false, inApp: false }, { ownerId: "foreign" }, { enabled: "yes" }])
    assert.equal((await set(patch)).status, 400);
  const date = "2027-01-04";
  assert.equal((await send("POST", "", { ...sample, assessmentDate: "2027-02-29" })).status, 400);
  const application = await (await send("POST", "", { ...sample, followUp: date,
    deadline: date, assessmentDate: date, offerDeadline: date, notes: "private text" })).json();
  assert.equal(application.assessmentDate, date);
  const a = worker(), b = worker();
  await a.schedule();
  assert.equal(await jobs.countDocuments(), 0);
  assert.equal((await set({ quietEnd: "09:00" })).status, 200);
  await Promise.all([a.schedule(), b.schedule()]);
  await a.schedule();
  assert.equal(await jobs.countDocuments(), 8);
  assert.equal((await read()).upcoming.length, 8);
  assert.equal(await a.deliverOne(), false);
  advance(30);
  await jobs.updateOne({ channel: "email" }, { $set: { lease: "crashed", leaseUntil: new Date("2027-01-04T03:32:00Z") } });
  const drain = async w => { while (await w.deliverOne()) {} };
  await Promise.all([drain(a), drain(b)]);
  assert.equal(delivery.messages.length, 3);
  advance(180);
  const restarted = worker();
  await restarted.schedule();
  await drain(restarted);
  await restarted.schedule();
  assert.equal(await restarted.deliverOne(), false);
  assert.equal(delivery.messages.length, 4);
  assert.equal(new Set(delivery.messages.map(m => m.messageId)).size, 4);
  assert.ok(delivery.messages.every(m => m.to === "alice@example.org" && !m.text.includes("private text")));
  assert.equal((await read()).recent.length, 4);
  await account("register", { ...credentials, email: "other@example.org" }, 201);
  await send("POST", "/auth/verify-email", { code: mailbox.messages.at(-1).code });
  assert.deepEqual((await read()).recent, []);
});

test("reminders discard changed dates, cancelled interviews and Closed follow-ups even between scans", async t => {
  const { set, send, worker, db, delivery, advance } = await remindersFixture(t);
  await set({ inApp: false });
  const a = worker();
  const body = { ...sample, followUp: "2027-01-04" };
  const app = await (await send("POST", "", body)).json();
  const round = { applicationId: app._id, round: "Panel", timeZone: "Asia/Kolkata",
    start: "2027-01-04T09:00", end: "2027-01-04T10:00" };
  const interview = await (await send("POST", "/interviews", round)).json();
  await a.schedule();
  assert.equal(await db.reminderJobs.countDocuments({ state: "pending" }), 2);
  const next = { ...body, followUp: "2027-01-05", version: 2 };
  assert.equal((await send("PUT", "/" + app._id, next)).status, 200);
  assert.equal((await send("PATCH", "/interviews/" + interview._id, { version: 1, status: "Cancelled" })).status, 200);
  await a.deliverOne();
  await a.deliverOne();
  assert.equal(await db.reminderJobs.countDocuments({ state: "cancelled" }), 2);
  await a.schedule();
  assert.equal(await db.reminderJobs.countDocuments({ state: "pending", occurrence: "2027-01-05" }), 1);
  assert.equal((await send("PUT", "/" + app._id, { ...next, version: 3, stage: "Closed" })).status, 200);
  advance(1440);
  await a.deliverOne();
  assert.equal(delivery.messages.length, 0);
  assert.equal(await db.reminderJobs.countDocuments({ state: "pending" }), 0);
});

test("reminders bound failed email retries and retain the failure after restart", async t => {
  const { set, send, worker, advance, read } = await remindersFixture(t);
  await set({ inApp: false });
  await send("POST", "", { ...sample, followUp: "2027-01-04" });
  let calls = 0;
  const transport = { async send() { calls++; throw Error("mail offline"); } };
  for (const delay of [0, 1, 2, 4]) {
    advance(delay);
    const w = worker(transport);
    await w.schedule();
    assert.equal(await w.deliverOne(), true);
    assert.equal(await w.deliverOne(), false);
  }
  advance(120);
  await worker(transport).schedule();
  assert.equal(await worker(transport).deliverOne(), false);
  assert.equal(calls, 4);
  assert.equal((await read()).recent[0].state, "failed");
});

test("reminders use applied dates for Monday summaries and skip a newly completed daily target", async t => {
  const { set, send, worker, advance, delivery } = await remindersFixture(t);
  await set({ daily: true, weekly: true, inApp: false, applicationReminders: false });
  await send("POST", "", { ...sample, appliedDate: "2027-01-03" });
  const w = worker();
  await w.schedule();
  advance(30);
  await w.deliverOne();
  assert.match(delivery.messages[0].text, /2026-12-28: 1 application\./);
  advance(480);
  await send("POST", "", { ...sample, company: "Nova", appliedDate: "2027-01-04" });
  await w.deliverOne();
  assert.equal(delivery.messages.length, 1);
  advance(1440);
  await w.schedule();
  await w.deliverOne();
  assert.match(delivery.messages[1].text, /0 of 1/);
});

test("reminders reschedule interviews by UTC instant, respect channel changes and stop on opt-out", async t => {
  const { send, set, worker, delivery, read, advance, db } = await remindersFixture(t);
  await set();
  const app = await (await send("POST", "", { ...sample, followUp: "" })).json();
  const data = { applicationId: app._id, round: "Technical", timeZone: "Asia/Kolkata",
    start: "2027-01-04T09:00", end: "2027-01-04T10:00" };
  const interview = await (await send("POST", "/interviews", data)).json();
  const w = worker();
  await w.schedule();
  const path = "/interviews/" + interview._id;
  assert.equal((await send("PUT", path, { ...data, version: 1, timeZone: "UTC",
    start: "2027-01-04T04:30", end: "2027-01-04T05:30" })).status, 200);
  await w.schedule();
  assert.equal(await db.reminderJobs.countDocuments({ state: "cancelled" }), 2);
  assert.equal(await w.deliverOne(), false);
  advance(60);
  await set({ email: false });
  while (await w.deliverOne()) {}
  assert.equal(delivery.messages.length, 0);
  const { recent } = await read();
  assert.equal(recent.length, 1);
  assert.match(recent[0].text, /Technical starts 2027-01-04 10:00 \(Asia\/Kolkata\)/);
  await set({ daily: true });
  await w.schedule();
  // set() spreads prefs with email: true, re-queuing the upcoming interview email plus both daily jobs.
  assert.equal((await read()).upcoming.length, 3);
  await set({ enabled: false });
  await w.schedule();
  assert.deepEqual((await read()).upcoming, []);
});

test("dashboard refresh is private and tracks saved changes", async t => {
  const { account, credentials, send, mailbox, db } = await fixture(t);
  const read = async () => {
    const res = await send("GET", "/dashboard");
    assert.equal(res.status, 200);
    return res.json();
  };
  assert.equal((await send("GET", "/dashboard")).status, 401);
  await account("register", credentials, 201);
  await send("POST", "/auth/verify-email", { code: mailbox.messages.at(-1).code });
  await db.applications.insertOne({ ...sample, ownerId: "other" });
  await db.offers.insertOne({ ownerId: "other" });
  await db.interviews.insertOne({ ownerId: "other" });
  assert.deepEqual(await read(), { items: [], offers: [], interviews: [], deadlines: [], timeZone: "UTC",
    interviewCounts: { upcoming: 0, today: 0, completed: 0 } });
  const res = await send("POST", "", sample, true, crypto.randomUUID());
  assert.equal(res.status, 201);
  const [item] = (await read()).items;
  assert.equal(item.company, "Orbit");
  assert.deepEqual((await read()).items, [item]);
  const edit = await send("PUT", "/" + item._id, { ...sample, stage: "Closed", version: item.version }, true, crypto.randomUUID());
  assert.equal(edit.status, 200);
  const [closed] = (await read()).items;
  assert.equal(closed.stage, "Closed");
  await send("DELETE", "/" + item._id, { version: closed.version });
  assert.equal((await read()).items.length, 0);
});

test("private campus simulation guards registration, updates messages and isolates reset", async t => {
  const { seedDemo } = await import("../server/demo.js");
  const { demoDashboard } = await import("../src/use-demo.js");
  const { dashboardLists } = await import("../src/dashboard.js");
  const client = await fixture(t);
  const { send, account, db, credentials, mailbox } = client;
  const path = "/campus/demo";
  await seedDemo(db);
  await seedDemo(db);
  assert.equal(await db.campusDemo.countDocuments(), 1);
  assert.equal((await send("GET",path)).status,401);
  async function register(email) {
    await account("register",{...credentials,email},201);
    assert.equal((await send("GET",path)).status,403);
    assert.equal((await send("POST","/auth/verify-email",{code:mailbox.messages.at(-1).code})).status,200);
  }
  await register("campus@example.org");
  const read = async () => (await send("GET",path)).json();
  let state = await read();
  const act = async (action,id,expected=200) => {
    const response = await send("POST",path,{action,id,zone:Intl.DateTimeFormat().resolvedOptions().timeZone,version:state.version});
    const data = await response.json();
    assert.equal(response.status,expected,data.error);
    if (expected === 200) state = data;
  };
  const counts = () => dashboardLists(demoDashboard(state,new Date().toLocaleDateString("sv-SE")),new Date()).map(rows => rows.length);
  await act("start");
  assert.equal(state.drives.length,15);
  assert.equal(state.inbox.length,16);
  assert.deepEqual(counts(),[7,1,1,4]);
  await act("apply","amazon",400);
  await act("apply","tcsqa",400);
  await act("apply","infsec",400);
  await act("save","tcs");
  assert.ok((await read()).drives[0].saved);
  await act("save","tcs");
  assert.equal(state.drives[0].saved,false);
  await act("apply","tcs");
  await act("apply","tcs",409);
  assert.deepEqual(counts(),[8,1,1,3]);
  assert.equal(state.inbox[0].subject,"Registration confirmation");
  const id = state.inbox[0].id;
  for (const action of ["read","star","archive"]) await act(action,id);
  const m = (await read()).inbox[0];
  assert.ok(m.read && m.starred && m.archived);
  await act("unread",id);
  assert.ok(!state.inbox[0].read);
  await act("delete",id);
  assert.ok(!state.inbox.some(row => row.id === id));
  await act("readAll");
  assert.ok(state.inbox.every(row => row.read));
  for (let i=0;i<3;i++) await act("advance","tcs");
  assert.equal(counts()[1],2);
  await act("advance","tcs");
  await act("advance","tcs");
  assert.equal(counts()[2],2);
  await act("withdraw","capgemini");
  assert.equal(state.drives.find(d=>d.id==="capgemini").status,"Withdrawn");
  await act("publish");
  assert.equal(state.drives.length,16);
  const first = client.cookie;
  const before = await read();
  await register("another@example.org");
  state = await read();
  assert.equal(state.enabled,false);
  await act("start");
  await act("reset");
  await act("hide");
  assert.equal(state.enabled,false);
  client.cookie = first;
  assert.deepEqual(await read(),before);
  for (const collection of [db.applications,db.offers,db.interviews,db.driveApplications,db.chatMessages])
    assert.equal(await collection.countDocuments(),0);
});

if (process.env.CAMPUS_BROWSER_TEST === "1") {
  test("Chrome campus simulation", async t => {
    const { checkCampus } = await import("./campus.browser.js");
    await checkCampus(t, await fixture(t, null, null, true));
  });
}

test("dashboard tracks owned rounds through edits, moves and terminal actions", async t => {
  const { send, account, db, credentials, mailbox } = await fixture(t);
  await account("register", credentials, 201);
  await send("POST", "/auth/verify-email", { code: mailbox.messages.at(-1).code });
  const app = await (await send("POST", "", { ...sample, stage: "Interview", interviewStatus: "Attended" })).json();
  const { dashboardLists } = await import("../src/dashboard.js");
  const fields = hour => ({ applicationId: app._id, round: "Round " + hour, location: "Room 3",
    timeZone: "UTC", start: "2099-05-01T" + hour + ":00", end: "2099-05-01T" + hour + ":45" });
  async function check(ids, completed) {
    const data = await (await send("GET", "/dashboard")).json();
    assert.deepEqual(data.interviewCounts, { upcoming: ids.length, today: 0, completed });
    assert.deepEqual(dashboardLists(data, new Date())[1].map(r => r.id), ids);
    assert.ok(data.interviews.every(r => r.round !== "Foreign"));
  }
  const create = async hour => (await send("POST", "/interviews", fields(hour))).json();
  const change = async (r, status) => {
    const res = await send("PATCH", "/interviews/" + r._id, { version: r.version, status });
    assert.equal(res.status, 200);
  };
  const a = await create(10);
  assert.equal(a.location, "Room 3");
  assert.equal((await create(10))._id,a._id);
  assert.equal(await db.interviews.countDocuments({}),1);
  const stored = await db.interviews.findOne({});
  const { _id, ...foreign } = stored;
  await db.interviews.insertOne({ ...foreign, ownerId: "other", round: "Foreign" });
  await check([a._id], 0);
  const b = await create(11);
  const c = await create(12);
  await check([a._id, b._id, c._id], 0);
  const finished = await (await send("PUT", "/interviews/" + a._id, {
    ...fields(10), version: a.version, status: "Completed", outcome: "Passed",
  })).json();
  assert.equal(finished.status, "Completed");
  assert.equal(finished.outcome, "Passed");
  await check([b._id, c._id], 1);
  const path = "/interviews/" + b._id;
  const moved = await (await send("PUT", path, { ...fields(14), version: 1 })).json();
  assert.equal(moved.status, "Rescheduled");
  assert.equal(moved._id, b._id);
  await check([c._id, b._id], 1);
  const edited = await (await send("PUT", path, { ...fields(14), version: 2, notes: "Bring ID" })).json();
  await check([c._id, b._id], 1);
  await change(c, "Cancelled");
  await check([b._id], 1);
  const missed = await (await send("PUT", path, { ...fields(14), version: edited.version, status: "Missed" })).json();
  assert.equal(missed.status, "Missed");
  await check([], 1);
  const d = await create(15);
  await check([d._id], 1);
  await change(d, "Attended");
  await check([], 2);
});

test("bounded dashboard and private page queries keep counts, sort and ownership",async t=>{
  const f=await fixture(t);
  const {db,account,send,credentials,mailbox}=f;
  await account("register",credentials,201);
  await send("POST","/auth/verify-email",{code:mailbox.messages.at(-1).code});
  const { _id:ownerId }=await db.users.findOne({});
  const get=path=>fetch(f.url+"/"+path,{headers:{cookie:f.cookie}});
  const read=async path=>{
    const res=await get(path);
    assert.equal(res.status,200,path);
    assert.match(res.headers.get("cache-control"),/no-store/);
    return res.json();
  };
  const apps=Array.from({length:35},(_,i)=>({ownerId,company:"Firm "+i,role:"Engineer",stage:"Applied",
    notes:"Private",updatedAt:new Date(),version:1}));
  await db.applications.insertMany(apps);
  const rounds=apps.map((a,i)=>({ownerId,applicationId:a._id,status:i?"Rescheduled":"Attended",
    start:new Date(Date.UTC(2099,0,i+1)),end:new Date(Date.UTC(2099,0,i+1,1)),round:"Technical "+i}));
  await db.interviews.insertMany([...rounds,{...rounds[1],ownerId:"foreign"}]);
  await db.offers.insertOne({ownerId,applicationId:apps[0]._id,acceptanceDeadline:"2099-02-01",acceptanceStatus:"Pending"});
  const initial=await read("applications/summary");
  assert.deepEqual(initial.counts,[35,34,1,35]);
  assert.equal(initial.interviewCounts.completed,1);
  assert.equal(initial.items.length,10);
  assert.equal(initial.items[0].notes,undefined);
  for(const section of [1,2,3]) {
    const data=await read("applications/summary?section="+section);
    assert.deepEqual(data.counts,initial.counts);
    assert.equal(data.detail.total,data.counts[section]);
    assert.ok(data.detail.rows.length<=25);
  }
  const page=await read("interviews?limit=5&page=2&q=Technical&order=desc&status=Rescheduled");
  assert.equal(page.pagination.total,34);
  assert.equal(page.items[0].round,"Technical 29");
  assert.equal(page.applications.length,5);
  const range=await read("interviews?from=2099-01-02&to=2099-01-03");
  assert.deepEqual(range.items.map(r=>r.round),["Technical 1"]);
  for(const path of ["interviews?limit=101","offers?page=-1","applications/summary?section=4","coding/submissions?limit=0",
    "mock-interviews?sort=ownerId","campus/context?page=2.5","resume-analyzer?limit=500","cover-letters?order=bad"])
    assert.equal((await get(path)).status,400,path);
  for(const col of [db.codingSubmissions,db.careerFeedback])
    await col.insertMany(apps.map((a,i)=>({ownerId,createdAt:new Date(i*1000),problemId:"practice",targetRole:"Developer",code:"private"})));
  const history=await read("coding/submissions?page=2&limit=10&compact=1");
  assert.equal(history.items.length,10);
  assert.equal(history.items[0].code,undefined);
  assert.equal((await read("coding/submissions/"+history.items[0].id)).code,"private");
  assert.equal((await read("career-feedback?limit=10&page=4")).items.length,5);
  await db.notifications.insertMany(apps.map((a,i)=>({ownerId,seq:i+1,title:a.company,hidden:false,body:"Saved",starred:i%2===0})));
  const inbox=await read("notifications?q=Firm&view=Starred&limit=5");
  assert.equal(inbox.items.length,5);
  assert.equal(inbox.nextSeq,27);
  assert.ok(inbox.items.every(n=>n.starred));
});
