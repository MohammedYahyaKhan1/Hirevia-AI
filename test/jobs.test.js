import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { FICTIONAL_LOCAL_FIXTURES, localFixtureFeed } from "../server/jobFeed.js";
import { isDue } from "../fields.js";

async function jobsFixture(t) {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "jobs_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const server = createServer(
    createApp(db, crypto.randomUUID() + crypto.randomUUID(), mailbox, null, "ab".repeat(32), null, {
      jobFeed: localFixtureFeed(FICTIONAL_LOCAL_FIXTURES),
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

test("job listings deduplicate repeated imports, isolate bookmarks, preserve expired references, and prevent double-click duplicate applications", async (t) => {
  const { db, browser } = await jobsFixture(t);
  const alice = browser();
  const bob = browser();

  assert.equal((await alice.json("GET", "/jobs")).status, 401);
  await alice.registerAndVerify("alice@example.org");
  await bob.registerAndVerify("bob@example.org");

  // Existing application Due now stays untouched
  const existingApp = await (await alice.json("POST", "/applications", {
    company: "ExistingCo", role: "Dev", stage: "Applied", followUp: "2027-01-05",
  })).json();

  // First import inserts all 6 fixtures (5 active + 1 expired)
  const imp1 = await (await alice.json("POST", "/jobs/import")).json();
  assert.equal(imp1.imported, 6);
  assert.equal(imp1.totalCatalog, 6);

  // Repeated import deduplicates -> 0 newly imported, catalog stays 6
  const imp2 = await (await alice.json("POST", "/jobs/import")).json();
  assert.equal(imp2.imported, 0);
  assert.equal(imp2.totalCatalog, 6);

  // Default catalogue hides expired listing
  const activeCat = await (await alice.json("GET", "/jobs")).json();
  assert.equal(activeCat.total, 5);
  const withExpired = await (await alice.json("GET", "/jobs?includeExpired=1")).json();
  assert.equal(withExpired.total, 6);

  // Normalized skill filtering merges React.js -> react and keeps Java distinct from JavaScript
  const reactJobs = await (await alice.json("GET", "/jobs?skill=React.js")).json();
  assert.ok(reactJobs.items.some((j) => j.company === "Nimbus Cloud"));
  const javaJobs = await (await alice.json("GET", "/jobs?skill=Java")).json();
  assert.equal(javaJobs.items.length, 1);
  assert.equal(javaJobs.items[0].company, "Banyan FinTech");

  // Alice bookmarks BOTH an active listing and the expired listing
  const activeJob = activeCat.items.find((j) => j.company === "Nimbus Cloud");
  const expiredJob = withExpired.items.find((j) => j.expired === true);
  assert.ok(expiredJob);

  const savedActive = await (await alice.json("POST", `/jobs/${activeJob.id}/save`, { notes: "Apply after updating portfolio" })).json();
  await alice.json("POST", `/jobs/${expiredJob.id}/save`, { notes: "Keep for reference" });
  assert.equal((await alice.json("PATCH", `/jobs/saved/${savedActive.id}`, { notes: "Updated note" })).status, 200);

  // User-specific bookmarks: Bob sees ZERO saved jobs and cannot edit/delete Alice's bookmark
  assert.deepEqual((await (await bob.json("GET", "/jobs/saved")).json()).items, []);
  assert.equal((await bob.json("PATCH", `/jobs/saved/${savedActive.id}`, { notes: "hack" })).status, 404);
  assert.equal((await bob.json("DELETE", `/jobs/saved/${savedActive.id}`)).status, 404);

  // Expired listing stays preserved in Alice's saved jobs even after source listing is deleted
  await db.jobListings.deleteOne({ _id: (await db.jobListings.findOne({ company: expiredJob.company }))._id });
  const aliceSaved = (await (await alice.json("GET", "/jobs/saved")).json()).items;
  assert.equal(aliceSaved.length, 2);
  const keptExpired = aliceSaved.find((s) => s.company === expiredJob.company);
  assert.equal(keptExpired.expired, true);
  assert.equal(keptExpired.listingRemoved, true);

  // Tracking requires explicit confirmation
  assert.equal((await alice.json("POST", `/jobs/${activeJob.id}/track`, { confirm: false })).status, 400);

  // Concurrent double-click on Track application creates ONLY ONE application record
  const [click1, click2] = await Promise.all([
    alice.json("POST", `/jobs/${activeJob.id}/track`, { confirm: true }),
    alice.json("POST", `/jobs/${activeJob.id}/track`, { confirm: true }),
  ]);
  const r1 = await click1.json();
  const r2 = await click2.json();
  assert.equal(r1.applicationId, r2.applicationId);
  assert.equal([r1.duplicate, r2.duplicate].filter((d) => !d).length, 1);
  assert.equal([r1.duplicate, r2.duplicate].filter((d) => d).length, 1);

  const allApps = await (await alice.json("GET", "/applications")).json();
  assert.equal(allApps.length, 2); // ExistingCo + exactly 1 Nimbus Cloud
  assert.equal(isDue(existingApp, "2027-01-04"), false);
  assert.equal(isDue(existingApp, "2027-01-05"), true);
});
