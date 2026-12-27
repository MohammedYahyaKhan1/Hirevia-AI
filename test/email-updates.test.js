import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { fakeGmailProvider, GMAIL_READONLY_SCOPE, gmailCallback, gmailProvider } from "../server/gmailProvider.js";
import { extractApplicationUpdate, sanitizeEmailText } from "../server/emailParser.js";
import { isDue } from "../fields.js";

async function emailFixture(t, gmail = fakeGmailProvider()) {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "mailupd_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  if (gmail) gmail.redirectUri = origin + gmailCallback;
  server.on(
    "request",
    createApp(db, crypto.randomUUID() + crypto.randomUUID(), mailbox, null, "ab".repeat(32), null, { gmail }),
  );

  t.after(async () => {
    server.close();
    try {
      await Promise.all(Object.values(db).map((c) => c.drop()));
    } finally {
      await client.close();
    }
  });

  function browser() {
    let cookie = "";
    let flowCookie = "";
    const req = async (method, path, body, csrf = true) => {
      const headers = {
        "Content-Type": "application/json",
        cookie: [cookie, flowCookie].filter(Boolean).join("; "),
        ...(csrf && { "X-Shortlane": "1" }),
      };
      const res = await fetch(origin + (path.startsWith("/api/") ? path : "/api" + path), {
        method,
        redirect: "manual",
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      for (const sc of res.headers.getSetCookie?.() || []) {
        const pair = sc.split(";")[0];
        if (pair.startsWith("gmailFlow=")) flowCookie = pair.endsWith("=") ? "" : pair;
        else cookie = [cookie.split("; ").filter((p) => p && !p.startsWith(pair.split("=")[0] + "=")), pair].flat().join("; ");
      }
      return res;
    };
    const registerAndVerify = async (email, password = "test-password-1") => {
      assert.equal((await req("POST", "/auth/register", { email, password })).status, 201);
      const code = mailbox.messages.filter((m) => m.to === email.toLowerCase()).at(-1).code;
      assert.equal((await req("POST", "/auth/verify-email", { code })).status, 200);
    };
    const connectGmail = async (code = "auth-1") => {
      const start = await req("POST", "/email-updates/connect");
      assert.equal(start.status, 200);
      const { url } = await start.json();
      const authUrl = new URL(url);
      assert.ok(authUrl.searchParams.get("scope").includes(GMAIL_READONLY_SCOPE));
      const state = authUrl.searchParams.get("state");
      const cb = await req("GET", `${gmailCallback}?state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}`);
      assert.equal(cb.status, 303);
      assert.equal(cb.headers.get("location"), "/?emailUpdates=connected");
    };
    return { req, registerAndVerify, connectGmail };
  }

  return { db, gmail, browser };
}

test("gmailProvider pins read-only scope, exact callback and disables incomplete config", () => {
  const env = {
    GOOGLE_CLIENT_ID: "cid",
    GOOGLE_CLIENT_SECRET: "csec",
    GOOGLE_GMAIL_REDIRECT_URI: "http://127.0.0.1:3000" + gmailCallback,
    GMAIL_ENCRYPTION_KEY: "ef".repeat(32),
  };
  const provider = gmailProvider(env);
  assert.ok(provider);
  const authUrl = new URL(provider.authorize({ state: "st", nonce: "nn" }));
  assert.equal(authUrl.searchParams.get("scope"), "openid " + GMAIL_READONLY_SCOPE);
  assert.equal(gmailProvider({ ...env, NODE_ENV: "production" }), null);
  assert.equal(gmailProvider({ ...env, GMAIL_ENCRYPTION_KEY: "short" }), null);
  assert.equal(gmailProvider({ ...env, GOOGLE_GMAIL_REDIRECT_URI: env.GOOGLE_GMAIL_REDIRECT_URI + "?x=1" }), null);
});

test("sanitizeEmailText and extractApplicationUpdate neutralize malicious payloads and minimize data", () => {
  const malicious = {
    messageId: "mal-1",
    from: "Recruiter <hr@acme.example>",
    subject: "=CMD('calc') <script>alert(1)</script> Interview with Acme for Backend Engineer\u202E",
    textBody: "<img src=x onerror=alert(1)><style>body{display:none}</style>We invite you to interview on 2027-02-15 at 14:30 javascript:alert(2) Req ID: REQ-77 " + "x".repeat(5000),
    date: new Date("2027-02-01T10:00:00Z"),
  };
  const { extracted, mailMeta } = extractApplicationUpdate(malicious);
  assert.ok(!mailMeta.subjectPreview.includes("<script>"));
  assert.ok(!mailMeta.subjectPreview.includes("\u202E"));
  assert.ok(mailMeta.subjectPreview.startsWith("'="));
  assert.ok(!mailMeta.snippet.includes("<img"));
  assert.ok(!mailMeta.snippet.includes("javascript:"));
  assert.ok(mailMeta.snippet.length <= 200);
  assert.equal(mailMeta.fromDomain, "acme.example");
  assert.equal(extracted.stage, "Interview");
  assert.equal(extracted.interviewDate, "2027-02-15");
  assert.equal(extracted.interviewTime, "14:30");
  assert.equal(extracted.requisitionId, "REQ-77");
  assert.ok(!sanitizeEmailText("<iframe src='evil'></iframe>safe").includes("iframe"));
});

test("email updates handle ambiguous matches, duplicate imports, rejection, confirmation via timeline, revoked consent, isolation and purge", async (t) => {
  const gmail = fakeGmailProvider();
  const { db, browser } = await emailFixture(t, gmail);
  const alice = browser();
  const bob = browser();

  assert.equal((await alice.req("GET", "/email-updates")).status, 401);
  await alice.registerAndVerify("alice@example.org");
  await bob.registerAndVerify("bob@example.org");

  // Unconnected state rejects label/scan requests
  assert.equal((await alice.req("GET", "/email-updates/labels")).status, 409);

  // Connect Gmail with read-only scope
  await alice.connectGmail("alice-code");
  assert.equal((await alice.req("POST", "/email-updates/scan")).status, 400); // requires label or query

  const labels = await (await alice.req("GET", "/email-updates/labels")).json();
  assert.ok(labels.labels.some((l) => l.id === "Label_Jobs"));
  assert.equal((await alice.req("PUT", "/email-updates/filters", { labels: ["Label_Jobs"], query: "" })).status, 200);

  // Create two similar applications to force ambiguous match on generic Acme email
  const app1 = await (await alice.req("POST", "/applications", {
    company: "Acme", role: "Backend Engineer", stage: "Applied", followUp: "2027-01-10", requisitionId: "AC-101",
  })).json();
  const app2 = await (await alice.req("POST", "/applications", {
    company: "Acme", role: "Backend Engineer", stage: "Applied", followUp: "2027-01-12", requisitionId: "AC-102",
  })).json();

  gmail.setMessages([
    {
      messageId: "msg-ambig-1",
      labelIds: ["Label_Jobs"],
      from: "talent@acme.example",
      subject: "Interview with Acme",
      textBody: "We would like to schedule a technical interview for the Backend Engineer role on 2027-01-20 at 10:30.",
      date: "2027-01-05T08:00:00Z",
    },
    {
      messageId: "msg-reject-1",
      labelIds: ["Label_Jobs"],
      from: "hr@othercorp.example",
      subject: "Application update from OtherCorp",
      textBody: "Unfortunately we are not moving forward with your application.",
      date: "2027-01-06T08:00:00Z",
    },
    {
      messageId: "msg-mal-1",
      labelIds: ["Label_Jobs"],
      from: "attacker@phish.example",
      subject: "<script>alert('xss')</script> Offer from Acme",
      textBody: "Formal offer letter for Req ID: AC-101 <img src=x onerror=alert(1)> javascript:steal()",
      date: "2027-01-07T08:00:00Z",
    },
  ]);

  // First scan creates 3 pending items
  const scan1 = await (await alice.req("POST", "/email-updates/scan")).json();
  assert.deepEqual(scan1, { scanned: 3, created: 3, duplicates: 0 });

  // Second scan skips all 3 as duplicates by providerMessageId
  const scan2 = await (await alice.req("POST", "/email-updates/scan")).json();
  assert.deepEqual(scan2, { scanned: 3, created: 0, duplicates: 3 });

  const list = await (await alice.req("GET", "/email-updates?state=pending")).json();
  assert.equal(list.items.length, 3);

  const ambig = list.items.find((i) => i.mailMeta.fromDomain === "acme.example");
  assert.match(ambig.mailMeta.sender,/talent@acme.example/);
  assert.equal(ambig.mailMeta.category,"Interview invitation");
  const message = await alice.req("GET","/email-updates/"+ambig.id+"/message");
  assert.equal(message.status,200);
  assert.match((await message.json()).text,/technical interview/);
  assert.equal((await bob.req("GET","/email-updates/"+ambig.id+"/message")).status,409);
  assert.equal(await db.notifications.countDocuments({title:"New recruitment email"}),3);
  assert.equal(ambig.matchStatus, "ambiguous");
  assert.equal(ambig.suggestedApplicationId, null);
  assert.equal(ambig.matchCandidates.length, 2);

  const mal = list.items.find((i) => i.mailMeta.fromDomain === "phish.example");
  assert.equal(mal.matchStatus, "matched");
  assert.equal(mal.suggestedApplicationId, app1._id);
  assert.ok(!mal.mailMeta.subjectPreview.includes("<script>"));
  assert.ok(!mal.mailMeta.snippet.includes("<img"));
  assert.ok(!mal.mailMeta.snippet.includes("javascript:"));

  const toReject = list.items.find((i) => i.mailMeta.fromDomain === "othercorp.example");

  // Bob cannot see, edit, confirm, or reject Alice's queue items
  assert.deepEqual((await (await bob.req("GET", "/email-updates")).json()).items, []);
  assert.equal((await bob.req("PATCH", `/email-updates/${ambig.id}`, { stage: "Offer" })).status, 404);
  assert.equal((await bob.req("POST", `/email-updates/${ambig.id}/reject`)).status, 404);
  assert.equal((await bob.req("POST", `/email-updates/${ambig.id}/confirm`, { action: "create", proposed: ambig.extracted })).status, 404);

  // Reject a proposed change -> clears snippet & subjectPreview, leaves applications untouched
  const rej = await (await alice.req("POST", `/email-updates/${toReject.id}/reject`)).json();
  assert.equal(rej.state, "rejected");
  assert.equal(rej.mailMeta.snippet, "");
  assert.equal(rej.mailMeta.subjectPreview, "");

  // Duplicate scan after rejection still skips rejected message ID
  const scan3 = await (await alice.req("POST", "/email-updates/scan")).json();
  assert.equal(scan3.duplicates, 3);
  assert.equal(scan3.created, 0);

  // Stale version conflict rejected on confirm
  assert.equal((await alice.req("POST", `/email-updates/${mal.id}/confirm`, {
    action: "update",
    applicationId: app1._id,
    version: 99,
    proposed: { ...mal.extracted, stage: "Offer" },
  })).status, 409);

  // Confirm ambiguous match after user selects app2 -> updates timeline atomically
  assert.equal((await alice.req("PATCH", `/email-updates/${ambig.id}`, {
    suggestedApplicationId: app2._id,
    stage: "Interview",
  })).status, 200);
  const confirmed = await alice.req("POST", `/email-updates/${ambig.id}/confirm`, {
    action: "update",
    applicationId: app2._id,
    version: 1,
    proposed: { ...ambig.extracted, stage: "Interview" },
  });
  assert.equal(confirmed.status, 200);
  const app2After = await (await alice.req("GET", `/applications/${app2._id}`)).json();
  assert.equal(app2After.stage, "Interview");
  assert.equal(app2After.version, 2);
  assert.equal(app2After.history.at(-1).type, "stageChanged");
  assert.equal(app2After.history.at(-1).from, "Applied");
  assert.equal(app2After.history.at(-1).to, "Interview");
  // Due now behaviour preserved
  assert.equal(isDue(app2After, "2027-01-11"), false);
  assert.equal(isDue(app2After, "2027-01-12"), true);

  // Cannot confirm the same item twice
  assert.equal((await alice.req("POST", `/email-updates/${ambig.id}/confirm`, {
    action: "update",
    applicationId: app2._id,
    version: 2,
    proposed: { stage: "Offer" },
  })).status, 409);

  const create = () => alice.req("POST","/email-updates/"+mal.id+"/confirm",{
    action:"create",schedule:true,timeZone:"Asia/Kolkata",proposed:{company:"Reviewed",role:"Engineer",
      stage:"Interview",interviewDate:"2099-01-20",interviewTime:"12:30",deadline:"2099-01-19"}});
  const responses = await Promise.all([create(),create()]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  const dashboard = await (await alice.req("GET","/applications/dashboard")).json();
  const reviewed = dashboard.items.filter(a=>a.company==="Reviewed");
  assert.equal(reviewed.length,1);
  assert.equal(reviewed[0].deadline,"2099-01-19");
  assert.deepEqual(dashboard.interviews.filter(i=>i.applicationId===reviewed[0]._id).map(i=>i.start),["2099-01-20T07:00:00.000Z"]);
  // Revoked consent marks gmail.expired = true and returns 409
  gmail.setRevoked(true);
  assert.equal((await alice.req("POST", "/email-updates/scan")).status, 409);
  const afterRevoke = await (await alice.req("GET", "/email-updates")).json();
  assert.equal(afterRevoke.expired, true);

  // Disconnect & purge revokes credential and removes retained mail data without deleting applications
  const disc = await (await alice.req("POST", "/email-updates/disconnect", { purge: true })).json();
  assert.equal(disc.disconnected, true);
  assert.equal(disc.purged, 3);
  assert.equal(gmail.revoked.length, 1);
  assert.equal(await db.emailUpdates.countDocuments({ ownerId: (await db.users.findOne({ email: "alice@example.org" }))._id }), 0);
  assert.equal((await (await alice.req("GET", "/applications")).json()).length, 3);
});

test("Gmail configuration errors and cancelled consent leave no connection",async t=>{
  const {browser}=await emailFixture(t,null);
  const user=browser();
  await user.registerAndVerify("config@example.org");
  const info=await (await user.req("GET","/email-updates")).json();
  assert.equal(info.enabled,false);
  assert.match(info.configurationError,/GOOGLE_CLIENT_ID/);
  assert.equal((await user.req("POST","/email-updates/connect")).status,503);
  const gmail=fakeGmailProvider();
  const client=(await emailFixture(t,gmail)).browser();
  await client.registerAndVerify("cancel@example.org");
  const {url}=await (await client.req("POST","/email-updates/connect")).json();
  const state=new URL(url).searchParams.get("state");
  const result=await client.req("GET",gmailCallback+"?error=access_denied&state="+state);
  assert.equal(result.headers.get("location"),"/?emailUpdates=cancelled");
  assert.equal((await (await client.req("GET","/email-updates")).json()).connected,false);
});

test("recruitment categories exclude ordinary messages",()=>{
  for(const subject of ["Application received","Technical interview","Online assessment","Candidate shortlisted","Offer letter","Application rejected","Campus registration reminder","Interview rescheduled","Document verification"]) {
    assert.ok(extractApplicationUpdate({subject}).mailMeta.category,subject);
  }
  assert.equal(extractApplicationUpdate({subject:"Grocery receipt"}).mailMeta.category,null);
});
