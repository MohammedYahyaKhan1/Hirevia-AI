import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { scheduler } from "../server/scheduler.js";
import { DEFAULT_OFFER_WEIGHTS, compareOffers, validateOfferWeights } from "../server/offerEngine.js";
import { isDue } from "../fields.js";

test("offer comparison ranks higher CTC with relocation vs lower local offer logically, adjusts on weight change, preserves ties, and never infers take-home", () => {
  const highReloc = {
    _id: "1",
    company: "MetroTech",
    role: "SWE",
    annualCtc: 1200000,
    fixedPay: 900000,
    variablePay: 300000,
    monthlyTakeHome: null, // Must NEVER be inferred from CTC!
    workDaysPerWeek: 5,
    location: "Mumbai",
    requiresRelocation: true,
    relocationCost: 300000,
    workMode: "onsite",
    bondMonths: 12,
    acceptanceDeadline: "2027-01-20",
  };
  const localOffer = {
    _id: "2",
    company: "LocalWorks",
    role: "SWE",
    annualCtc: 900000,
    fixedPay: 850000,
    variablePay: 50000,
    monthlyTakeHome: 62000,
    workDaysPerWeek: 5,
    location: "HomeCity",
    requiresRelocation: false,
    relocationCost: 0,
    workMode: "remote",
    bondMonths: 0,
    acceptanceDeadline: "2027-01-25",
  };

  const defaultRank = compareOffers([highReloc, localOffer], DEFAULT_OFFER_WEIGHTS);
  assert.equal(defaultRank[0].company, "LocalWorks");
  const metro = defaultRank.find((c) => c.company === "MetroTech");
  assert.equal(metro.contributions.monthlyTakeHome.normalized, null);
  assert.equal(metro.contributions.monthlyTakeHome.points, 0);
  assert.ok(metro.missingFields.includes("monthlyTakeHome"));
  assert.equal(metro.netFirstYearCtc, 900000);

  // Weight 100% on annualCtc -> MetroTech wins logically
  const ctcOnly = compareOffers([highReloc, localOffer], {
    fixedPay: 0, annualCtc: 100, monthlyTakeHome: 0, relocation: 0, workMode: 0, bond: 0,
  });
  assert.equal(ctcOnly[0].company, "MetroTech");

  // Preserve ties cleanly (rank 1, 1)
  const tieA = { ...localOffer, _id: "a", company: "Alpha" };
  const tieB = { ...localOffer, _id: "b", company: "Beta" };
  const tied = compareOffers([tieB, tieA], DEFAULT_OFFER_WEIGHTS);
  assert.equal(tied[0].rank, 1);
  assert.equal(tied[1].rank, 1);
  assert.equal(tied[0].totalScore, tied[1].totalScore);

  assert.ok(validateOfferWeights({ ...DEFAULT_OFFER_WEIGHTS, annualCtc: 50 }).error);
});

test("offers API isolates owners, never infers take-home, updates weights, feeds acceptance deadlines into reminders, and preserves Due now", async (t) => {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "off_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const server = createServer(createApp(db, crypto.randomUUID() + crypto.randomUUID(), mailbox)).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  t.after(async () => {
    server.close();
    try { await Promise.all(Object.values(db).map((c) => c.drop())); }
    finally { await client.close(); }
  });

  function browser() {
    let cookie = "";
    const json = async (method, p, body) => {
      const res = await fetch(base + p, {
        method,
        headers: { "Content-Type": "application/json", cookie, "X-Shortlane": "1" },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const sc = res.headers.getSetCookie?.() || [];
      if (sc.length) cookie = sc.map((c) => c.split(";")[0]).join("; ");
      return res;
    };
    const registerAndVerify = async (email) => {
      assert.equal((await json("POST", "/auth/register", { email, password: "test-password-1" })).status, 201);
      const code = mailbox.messages.filter((m) => m.to === email).at(-1).code;
      assert.equal((await json("POST", "/auth/verify-email", { code })).status, 200);
    };
    return { json, registerAndVerify };
  }

  const alice = browser();
  const bob = browser();
  assert.equal((await alice.json("GET", "/offers")).status, 401);
  await alice.registerAndVerify("alice@example.org");
  await bob.registerAndVerify("bob@example.org");

  const app1 = await (await alice.json("POST", "/applications", {
    company: "MetroTech", role: "SWE", stage: "Offer", followUp: "2027-01-10",
  })).json();
  const app2 = await (await alice.json("POST", "/applications", {
    company: "LocalWorks", role: "SWE", stage: "Offer", followUp: "2027-01-12",
  })).json();

  // Bob cannot link an offer to Alice's application
  assert.equal((await bob.json("POST", "/offers", {
    applicationId: app1._id, company: "X", role: "Y",
  })).status, 404);

  const o1 = await (await alice.json("POST", "/offers", {
    applicationId: app1._id,
    company: "MetroTech",
    role: "SWE",
    annualCtc: 1200000,
    fixedPay: 900000,
    variablePay: 300000,
    monthlyTakeHome: "",
    requiresRelocation: true,
    relocationCost: 250000,
    workMode: "onsite",
    bondMonths: 12,
    acceptanceDeadline: "2027-01-15",
  })).json();
  assert.equal(o1.monthlyTakeHome, null, "Take-home must never be inferred from CTC");

  await alice.json("POST", "/offers", {
    applicationId: app2._id,
    company: "LocalWorks",
    role: "SWE",
    annualCtc: 900000,
    fixedPay: 850000,
    variablePay: 50000,
    monthlyTakeHome: 62000,
    requiresRelocation: false,
    workMode: "remote",
    bondMonths: 0,
    acceptanceDeadline: "2027-01-20",
  });

  // Owner isolation
  assert.deepEqual((await (await bob.json("GET", "/offers")).json()).offers, []);
  assert.equal((await bob.json("DELETE", "/offers/" + o1.id)).status, 404);

  // Acceptance deadline feeds directly into the Smart reminder scheduler
  await alice.json("PUT", "/me/reminders", {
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
  const w = scheduler(db, fakeMailbox(), () => new Date("2027-01-14T00:00:00Z"));
  await w.schedule();
  const offerReminder = await db.reminderJobs.findOne({ event: "offer/" + o1.id, channel: "inApp" });
  assert.ok(offerReminder, "Offer acceptance deadline must schedule a reminder job");
  assert.equal(offerReminder.occurrence, "2027-01-15");

  // Re-rank with 100% weight on CTC
  const reRanked = await (await alice.json("PUT", "/offers/weights", {
    fixedPay: 0, annualCtc: 100, monthlyTakeHome: 0, relocation: 0, workMode: 0, bond: 0,
  })).json();
  assert.equal(reRanked.comparison[0].company, "MetroTech");

  const decide = () => alice.json("PUT","/offers/"+o1.id,{...o1,acceptanceStatus:"Accepted"});
  assert.equal((await decide()).status,200);
  assert.equal((await decide()).status,409);
  const dashboard = await (await alice.json("GET","/applications/dashboard")).json();
  const { dashboardLists } = await import("../src/dashboard.js");
  const lists = dashboardLists(dashboard,new Date("2027-01-10T10:00Z"));
  assert.equal(lists[2].find(o=>o.id===o1.id).acceptanceStatus,"Accepted");
  assert.ok(!lists[3].some(t=>t.id==="offer:"+o1.id));
  assert.deepEqual(dashboard.items.find(a=>a._id===app1._id).offerDecisions,["Accepted"]);
  // Due now behaviour preserved
  assert.equal(isDue(app1, "2027-01-09"), false);
  assert.equal(isDue(app1, "2027-01-10"), true);
});
