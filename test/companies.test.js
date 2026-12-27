import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { isDue } from "../fields.js";

async function companiesFixture(t) {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "comp_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const server = createServer(
    createApp(db, crypto.randomUUID() + crypto.randomUUID(), mailbox, null, "ab".repeat(32), null, {
      moderators: ["mod@example.org"],
    }),
  ).listen(0, "127.0.0.1");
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

  return { db, browser };
}

test("company profiles keep pending posts private, omit author contact details, re-queue edits, support reporting, and enforce moderator allowlist", async (t) => {
  const { browser } = await companiesFixture(t);
  const alice = browser();
  const bob = browser();
  const mod = browser();

  assert.equal((await alice.json("GET", "/companies")).status, 401);
  await alice.registerAndVerify("alice@example.org");
  await bob.registerAndVerify("bob@example.org");
  await mod.registerAndVerify("mod@example.org");

  // Preserve Due now
  const app = await (await alice.json("POST", "/applications", {
    company: "Nimbus Cloud", role: "Frontend", stage: "Applied", followUp: "2027-01-10",
  })).json();

  // Directory seeds official profiles
  const dir = await (await alice.json("GET", "/companies")).json();
  assert.equal(dir.isModerator, false);
  assert.ok(dir.items.length >= 3);
  const modDir = await (await mod.json("GET", "/companies")).json();
  assert.equal(modDir.isModerator, true);

  // Unauthorized moderation rejected (403)
  assert.equal((await alice.json("GET", "/companies/moderation")).status, 403);
  assert.equal((await alice.json("POST", "/companies", { name: "EvilCo" })).status, 403);

  // Alice submits an anonymized experience -> starts PENDING (private!)
  const submitRes = await alice.json("POST", "/companies/nimbus-cloud/experiences", {
    role: "Frontend Developer Intern",
    difficulty: "medium",
    outcome: "selected",
    rating: 4,
    roundsSummary: "Three clear rounds covering React and accessibility.",
    questions: ["Explain focus trapping in dialogs."],
    tips: "Review semantic HTML.",
  });
  assert.equal(submitRes.status, 201);
  const submitted = await submitRes.json();
  assert.equal(submitted.status, "pending");

  // Bob sees ZERO public experiences and aggregate rating is null (pending kept private!)
  const bobDetail1 = await (await bob.json("GET", "/companies/nimbus-cloud")).json();
  assert.equal(bobDetail1.experiences.length, 0);
  assert.equal(bobDetail1.stats.count, 0);
  assert.equal(bobDetail1.stats.averageRating, null);
  assert.equal(bobDetail1.company.dataSource, "official");

  // Unauthorized moderation approve rejected (403)
  assert.equal((await bob.json("POST", `/companies/moderation/${submitted.id}`, { decision: "approve" })).status, 403);

  // Moderator approves the pending post
  const queue1 = await (await mod.json("GET", "/companies/moderation")).json();
  assert.equal(queue1.pending.length, 1);
  assert.equal((await mod.json("POST", `/companies/moderation/${submitted.id}`, { decision: "approve" })).status, 200);

  // Public response shows approved post, updates aggregate rating, and OMITS author contact details
  const bobDetail2 = await (await bob.json("GET", "/companies/nimbus-cloud")).json();
  assert.equal(bobDetail2.experiences.length, 1);
  assert.equal(bobDetail2.stats.count, 1);
  assert.equal(bobDetail2.stats.averageRating, 4);
  const serialized = JSON.stringify(bobDetail2.experiences[0]);
  assert.ok(!serialized.includes("alice@example.org"));
  assert.ok(!("authorId" in bobDetail2.experiences[0]));
  assert.equal(bobDetail2.experiences[0].isAuthor, false);

  // Bob reports the approved post (duplicate report from same user deduplicated)
  assert.equal((await bob.json("POST", `/companies/experiences/${submitted.id}/report`, { reason: "Contains outdated round info" })).status, 201);
  const dupRep = await (await bob.json("POST", `/companies/experiences/${submitted.id}/report`, { reason: "Spam" })).json();
  assert.equal(dupRep.duplicate, true);
  assert.equal(dupRep.reportCount, 1);

  const queue2 = await (await mod.json("GET", "/companies/moderation")).json();
  assert.equal(queue2.reported.length, 1);
  assert.ok(!JSON.stringify(queue2.reported[0]).includes("bob@example.org"));

  // Alice edits her approved post -> returns to PENDING (hidden from public until re-approved!)
  assert.equal((await bob.json("PUT", `/companies/experiences/${submitted.id}`, {
    role: "Hacked", difficulty: "hard", outcome: "rejected", rating: 1, roundsSummary: "Unauthorized edit",
  })).status, 404);
  const edited = await (await alice.json("PUT", `/companies/experiences/${submitted.id}`, {
    role: "Frontend Developer Intern",
    difficulty: "hard",
    outcome: "selected",
    rating: 5,
    roundsSummary: "Updated summary with extra detail about accessibility round.",
  })).json();
  assert.equal(edited.status, "pending");

  const bobDetail3 = await (await bob.json("GET", "/companies/nimbus-cloud")).json();
  assert.equal(bobDetail3.experiences.length, 0);
  assert.equal(bobDetail3.stats.count, 0);

  // Due now preserved
  assert.equal(isDue(app, "2027-01-09"), false);
  assert.equal(isDue(app, "2027-01-10"), true);
});
