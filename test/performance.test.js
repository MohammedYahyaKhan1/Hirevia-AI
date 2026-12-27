import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { createServer } from "node:http";
import { once } from "node:events";
import { MongoClient } from "mongodb";
import { createApp } from "../server/app.js";
import { collections, ensureIndexes } from "../server/auth.js";
import { fakeMailbox } from "../server/mail.js";
import { bootstrapAdmin } from "../server/bootstrap-admin.js";
import { createCache, memoryCache } from "../server/cache.js";
import { runBenchmark } from "../server/profile-bench.js";

test("createCache with unreachable REDIS_URL falls back cleanly without throwing", async () => {
  const cache = createCache({ REDIS_URL: "redis://127.0.0.1:1" }, { defaultTtlMs: 10_000 });
  assert.equal(cache.backend, "redis-with-memory-fallback");
  await cache.set("user:u1:counts:2026-12-23", { total: 4 }, 10_000);
  assert.deepEqual(await cache.get("user:u1:counts:2026-12-23"), { total: 4 });
  await cache.invalidatePrefix("user:u1:");
  assert.equal(await cache.get("user:u1:counts:2026-12-23"), null);
  await cache.close();
});

test("performance benchmark confirms IXSCAN plans and matching cold/warm counts on isolated synthetic dataset", async () => {
  const report = await runBenchmark(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { appsPerOwner: 100, ownerCount: 2 },
  );
  assert.equal(report.dataset.totalDocs, 200);
  assert.match(report.explain.list.plan, /^IXSCAN/);
  assert.match(report.explain.dueNow.plan, /^IXSCAN/);
  assert.match(report.explain.stageFollowUp.plan, /^IXSCAN/);
  assert.match(report.explain.appliedDateRange.plan, /^IXSCAN/);
  assert.equal(report.timings.matches, true);
});

test("caching: cold vs warm hits, stage-change invalidation, cross-user & cross-institution isolation, and simulated cache failure", async (t) => {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "perf_" + Date.now() + "_" + Math.floor(Math.random() * 1e6) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const cache = memoryCache({ defaultTtlMs: 30_000 });
  const app = createApp(
    db,
    "test-jwt-secret-with-at-least-32-characters-perf",
    mailbox,
    null,
    "9a".repeat(32),
    null,
    { cache },
  );
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections?.();
    server.close();
    try { await Promise.all(Object.values(db).map((c) => c.drop())); }
    finally { await client.close(); }
  });

  function browser(url = baseUrl) {
    const jar = new Map();
    async function send(method, p, body) {
      const cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
      const res = await fetch(url + p, {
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
    }
    return { send, registerVerified };
  }

  const admin = browser();
  const offA = browser();
  const offB = browser();
  const alice = browser();
  const bob = browser();

  await admin.registerVerified("admin@perf.test");
  await offA.registerVerified("off-a@perf.test");
  await offB.registerVerified("off-b@perf.test");
  await alice.registerVerified("alice@perf.test");
  await bob.registerVerified("bob@perf.test");

  await bootstrapAdmin(db, "admin@perf.test", "admin@perf.test");
  const instA = await (await admin.send("POST", "/api/admin/institutions", { name: "Perf A" })).json();
  const instB = await (await admin.send("POST", "/api/admin/institutions", { name: "Perf B" })).json();
  await admin.send("POST", "/api/admin/memberships", { email: "off-a@perf.test", role: "officer", status: "active", institutionId: instA.id });
  await admin.send("POST", "/api/admin/memberships", { email: "off-b@perf.test", role: "officer", status: "active", institutionId: instB.id });

  // Seed applications for Alice & Bob
  const aliceApp = await (await alice.send("POST", "/api/applications", {
    company: "Nimbus", role: "SWE", stage: "Applied", followUp: "2020-01-01",
  })).json();
  await bob.send("POST", "/api/applications", {
    company: "Orbit", role: "SWE", stage: "Interview",
  });

  // 1. Cold vs warm request on Alice's dashboard counts
  const s0 = cache.stats();
  const cold = await (await alice.send("GET", "/api/applications?page=1&today=2026-12-23")).json();
  assert.equal(cold.counts.total, 1);
  assert.equal(cold.counts.offers, 0);
  assert.equal(cold.counts.dueNow, 1);
  assert.equal(cache.stats().misses, s0.misses + 1);

  const warm = await (await alice.send("GET", "/api/applications?page=1&today=2026-12-23")).json();
  assert.deepEqual(warm.counts, cold.counts);
  assert.equal(cache.stats().hits, s0.hits + 1);

  // 2. Isolation across users: Bob gets his own counts (NOT Alice's cached counts)
  const bobCounts = await (await bob.send("GET", "/api/applications?page=1&today=2026-12-23")).json();
  assert.equal(bobCounts.counts.interviews, 1);
  assert.equal(bobCounts.counts.dueNow, 0);

  // 3. Update stage -> cache invalidated -> fresh counts returned immediately (Bob cache untouched!)
  const beforeAliceEdit = cache.stats();
  assert.equal(
    (await alice.send("PUT", `/api/applications/${aliceApp._id}`, {
      company: "Nimbus", role: "SWE", stage: "Offer", followUp: "2020-01-01", version: aliceApp.version,
    })).status,
    200,
  );
  assert.ok(cache.stats().invalidations > beforeAliceEdit.invalidations);
  const afterEdit = await (await alice.send("GET", "/api/applications?page=1&today=2026-12-23")).json();
  assert.equal(afterEdit.counts.offers, 1);
  assert.equal(afterEdit.counts.dueNow, 1);

  // 4. Isolation across institutions for cached placement reports
  const repA = await (await offA.send("GET", `/api/officer/placement-report?institutionId=${instA.id}`)).json();
  const repB = await (await offB.send("GET", `/api/officer/placement-report?institutionId=${instB.id}`)).json();
  assert.equal(repA.institution.name, "Perf A");
  assert.equal(repB.institution.name, "Perf B");

  // 5. Simulate total cache failure -> API still succeeds directly against MongoDB!
  const brokenCache = {
    backend: "broken",
    async get() { throw new Error("Cache read failure"); },
    async set() { throw new Error("Cache write failure"); },
    async invalidatePrefix() { throw new Error("Cache invalidate failure"); },
  };
  const failApp = createApp(db, "test-jwt-secret-with-at-least-32-characters-perf", mailbox, null, "9a".repeat(32), null, { cache: brokenCache });
  const failSrv = createServer(failApp).listen(0, "127.0.0.1");
  await once(failSrv, "listening");
  t.after(() => {
    failSrv.closeAllConnections?.();
    failSrv.close();
  });
  const failUrl = `http://127.0.0.1:${failSrv.address().port}`;
  const failAlice = browser(failUrl);
  assert.equal((await failAlice.send("POST", "/api/auth/login", { email: "alice@perf.test", password: "strong-password-123" })).status, 200);
  const resilient = await failAlice.send("GET", "/api/applications?page=1&today=2026-12-23");
  assert.equal(resilient.status, 200);
  const resilientJson = await resilient.json();
  assert.equal(resilientJson.counts.offers, 1);
  assert.equal(resilientJson.counts.dueNow, 1);
});

test("regression: RESP2 Redis adapter handles UTF-8, AUTH failure, and atomic versioned prefix invalidation", async (t) => {
  const kv = new Map();
  const parseArgs = (buf) => {
    const str = buf.toString("utf8");
    const cmds = [];
    let i = 0;
    while (i < str.length) {
      if (str[i] !== "*") break;
      const eol = str.indexOf("\r\n", i);
      const count = Number(str.slice(i + 1, eol));
      i = eol + 2;
      const args = [];
      for (let k = 0; k < count; k++) {
        const dl = str.indexOf("\r\n", i);
        const len = Number(str.slice(i + 1, dl));
        i = dl + 2;
        const b = Buffer.from(str.slice(i), "utf8").subarray(0, len);
        const val = b.toString("utf8");
        args.push(val);
        i += val.length + 2;
      }
      cmds.push(args);
    }
    return cmds;
  };
  const encodeBulk = (val) => {
    if (val === null || val === undefined) return Buffer.from("$-1\r\n", "utf8");
    const b = Buffer.from(String(val), "utf8");
    return Buffer.concat([Buffer.from(`$${b.length}\r\n`, "utf8"), b, Buffer.from("\r\n", "utf8")]);
  };

  const redisSrv = net.createServer((sock) => {
    let authed = false;
    sock.on("data", (chunk) => {
      for (const args of parseArgs(chunk)) {
        const op = (args[0] || "").toUpperCase();
        if (op === "AUTH") {
          if (args[1] === "good-pass") { authed = true; sock.write("+OK\r\n"); }
          else sock.write("-ERR invalid password\r\n");
        } else if (!authed) {
          sock.write("-NOAUTH Authentication required\r\n");
        } else if (op === "GET") {
          sock.write(encodeBulk(kv.has(args[1]) ? kv.get(args[1]) : null));
        } else if (op === "SET") {
          kv.set(args[1], args[2]);
          sock.write("+OK\r\n");
        } else if (op === "INCR") {
          const next = (Number(kv.get(args[1]) || 0) + 1);
          kv.set(args[1], String(next));
          sock.write(`:${next}\r\n`);
        }
      }
    });
  }).listen(0, "127.0.0.1");
  await once(redisSrv, "listening");
  t.after(() => redisSrv.close());

  const port = redisSrv.address().port;
  const cache = createCache({ REDIS_URL: `redis://:good-pass@127.0.0.1:${port}` });
  const utf8Payload = { label: "₹12,00,000 — Nimbus 🚀", count: 2 };
  await cache.set("user:alice:counts:2026-12-23", utf8Payload, 30_000);

  // Read via a fresh second cache instance (simulating another Node worker with empty local memory!)
  const peer = createCache({ REDIS_URL: `redis://:good-pass@127.0.0.1:${port}` });
  assert.deepEqual(await peer.get("user:alice:counts:2026-12-23"), utf8Payload);

  // Invalidate on first instance -> second instance MUST see null from Redis (no stale read!)
  await cache.invalidatePrefix("user:alice:");
  assert.equal(await peer.get("user:alice:counts:2026-12-23"), null);

  // Bad password trips circuit breaker cleanly and still falls back to local memory
  const badAuth = createCache({ REDIS_URL: `redis://:wrong-pass@127.0.0.1:${port}` });
  await badAuth.set("user:bob:counts:2026-12-23", { total: 7 }, 30_000);
  assert.equal(badAuth.isAvailable(), false);
  assert.deepEqual(await badAuth.get("user:bob:counts:2026-12-23"), { total: 7 });

  await cache.close();
  await peer.close();
  await badAuth.close();
});

test("regression: stale in-flight read cannot overwrite cache after invalidation", async () => {
  const cache = memoryCache({ defaultTtlMs: 30_000 });
  const prefix = "user:alice:";
  const key = prefix + "counts:2026-12-23";
  const verBefore = cache.captureVersion(prefix);
  // Concurrent write occurs while read is in flight
  await cache.invalidatePrefix(prefix);
  const stored = await cache.set(key, { offers: 0 }, 30_000, { prefix, expectedVersion: verBefore });
  assert.equal(stored, false);
  assert.equal(cache.stats().staleSkips, 1);
  assert.equal(await cache.get(key), null);
});

test("regression: placement report cache invalidates on drive update/delete and rejects malformed filters", async (t) => {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "perfreg_" + Date.now() + "_" + Math.floor(Math.random() * 1e6) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const cache = memoryCache({ defaultTtlMs: 30_000 });
  const app = createApp(db, "test-jwt-secret-with-at-least-32-characters-perfreg", mailbox, null, "bc".repeat(32), null, { cache });
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections?.();
    server.close();
    try { await Promise.all(Object.values(db).map((c) => c.drop())); }
    finally { await client.close(); }
  });

  function browser() {
    const jar = new Map();
    async function send(method, p, body) {
      const cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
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
    }
    return { send, registerVerified };
  }

  const admin = browser();
  const offA = browser();
  const offB = browser();
  await admin.registerVerified("admin@reg.test");
  await offA.registerVerified("offa@reg.test");
  await offB.registerVerified("offb@reg.test");
  await bootstrapAdmin(db, "admin@reg.test", "admin@reg.test");
  const instA = await (await admin.send("POST", "/api/admin/institutions", { name: "Reg A" })).json();
  const instB = await (await admin.send("POST", "/api/admin/institutions", { name: "Reg B" })).json();
  await admin.send("POST", "/api/admin/memberships", { email: "offa@reg.test", role: "officer", status: "active", institutionId: instA.id });
  await admin.send("POST", "/api/admin/memberships", { email: "offb@reg.test", role: "officer", status: "active", institutionId: instB.id });

  const drive = await (await offA.send("POST", "/api/officer/drives", {
    institutionId: instA.id, companyName: "OldName", role: "SDE", status: "draft",
  })).json();

  // Warm cache
  const rep1 = await (await offA.send("GET", `/api/officer/placement-report?institutionId=${instA.id}`)).json();
  assert.equal(rep1.byDrive[0].companyName, "OldName");

  // Cross-college officer still gets 403 even with warm cache
  assert.equal((await offB.send("GET", `/api/officer/placement-report?institutionId=${instA.id}`)).status, 403);

  // Malformed filter params return 400
  assert.equal((await offA.send("GET", `/api/officer/placement-report?institutionId=${instA.id}&driveId=bad-id`)).status, 400);
  assert.equal((await offA.send("GET", `/api/officer/placement-report?institutionId=${instA.id}&graduationYear=abc`)).status, 400);
  assert.equal((await offA.send("GET", `/api/officer/placement-report?institutionId=${instA.id}&branch=IT&branch=CSE`)).status, 400);

  // Update drive -> cache invalidated -> fresh companyName & status
  assert.equal((await offA.send("PUT", `/api/officer/drives/${drive.id}`, {
    companyName: "NewName", role: "SDE", status: "draft",
  })).status, 200);
  const rep2 = await (await offA.send("GET", `/api/officer/placement-report?institutionId=${instA.id}`)).json();
  assert.equal(rep2.byDrive[0].companyName, "NewName");

  // Transition drive -> cache invalidated -> fresh status
  assert.equal((await offA.send("POST", `/api/officer/drives/${drive.id}/transition`, { action: "publish" })).status, 200);
  const rep3 = await (await offA.send("GET", `/api/officer/placement-report?institutionId=${instA.id}`)).json();
  assert.equal(rep3.byDrive[0].status, "open");

  // Delete drive -> cache invalidated -> empty byDrive
  assert.equal((await offA.send("DELETE", `/api/officer/drives/${drive.id}`)).status, 204);
  const rep4 = await (await offA.send("GET", `/api/officer/placement-report?institutionId=${instA.id}`)).json();
  assert.equal(rep4.byDrive.length, 0);
});
