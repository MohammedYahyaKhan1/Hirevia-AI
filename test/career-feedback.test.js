import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";
import { fakeAiAdapter } from "../server/aiAdapter.js";

test("career feedback requires consent, uses owner-scoped records, and persists recommendations", async (t) => {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "career_" + crypto.randomUUID().slice(0, 8) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const app = createApp(db, crypto.randomUUID() + crypto.randomUUID(), mailbox, null, "ab".repeat(32), null, {
    aiAdapter: fakeAiAdapter(),
    env: { AI_DAILY_QUOTA: "3" },
  });
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  t.after(async () => {
    server.close();
    try {
      await Promise.all(Object.values(db).map((collection) => collection.drop()));
    } finally {
      await client.close();
    }
  });

  function browser() {
    let cookie = "";
    async function json(method, path, body) {
      const response = await fetch(base + path, {
        method,
        headers: { "Content-Type": "application/json", cookie, "X-Shortlane": "1" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const cookies = response.headers.getSetCookie?.() || [];
      if (cookies.length) cookie = cookies.map((value) => value.split(";")[0]).join("; ");
      return response;
    }
    return {
      json,
      async register(email) {
        assert.equal((await json("POST", "/auth/register", { email, password: "test-password-1" })).status, 201);
        const code = mailbox.messages.filter((message) => message.to === email).at(-1).code;
        assert.equal((await json("POST", "/auth/verify-email", { code })).status, 200);
      },
    };
  }

  const alice = browser();
  const bob = browser();
  await alice.register("career-alice@example.org");
  await bob.register("career-bob@example.org");
  await db.users.updateOne(
    { email: "career-alice@example.org" },
    { $set: { profile: { experience: "Built practice APIs.", skills: ["Node.js"] } } },
  );
  await db.applications.insertOne({
    ownerId: (await db.users.findOne({ email: "career-alice@example.org" }))._id,
    company: "Example Org",
    role: "Backend Developer",
    stage: "Interview",
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  const previewResponse = await alice.json("GET", "/career-feedback?targetRole=Backend%20Developer");
  assert.equal(previewResponse.status, 200, JSON.stringify(await previewResponse.clone().json()));
  const preview = await previewResponse.json();
  assert.equal(preview.contextPreview.applications.length, 1);
  assert.equal(preview.provider.name, "Demo mode (simulated)");
  assert.equal((await alice.json("POST", "/career-feedback", { targetRole: "Backend Developer" })).status, 400);

  const createdResponse = await alice.json("POST", "/career-feedback", {
    targetRole: "Backend Developer",
    consentExternalAi: true,
  });
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  assert.match(created.feedback.summary, /Demo-only simulated/);
  assert.equal(created.context.applicationsAnalyzed, 1);
  assert.equal((await bob.json("GET", "/career-feedback")).status, 200);
  const bobData = await (await bob.json("GET", "/career-feedback")).json();
  assert.deepEqual(bobData.items, []);
  assert.equal((await bob.json("DELETE", "/career-feedback/" + created.id)).status, 404);
  assert.equal((await alice.json("DELETE", "/career-feedback/" + created.id)).status, 204);
});
