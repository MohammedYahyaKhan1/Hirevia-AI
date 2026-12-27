import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import { MongoClient, ObjectId } from "mongodb";
import { createApp } from "../server/app.js";
import { collections, ensureIndexes } from "../server/auth.js";
import { fakeMailbox } from "../server/mail.js";
import { bootstrapAdmin } from "../server/bootstrap-admin.js";
import { escapeRegex, installGlobalSearch } from "../server/globalSearch.js";

test("escapeRegex neutralizes regex punctuation for literal matching", () => {
  const rx = new RegExp(escapeRegex("A+B [Labs].* (C++)"), "i");
  assert.ok(rx.test("Role at A+B [Labs].* (C++) team"));
  assert.ok(!rx.test("Role at AAB LabsX CXX team"));
});

test("global search skips uninstalled modules gracefully", async (t) => {
  const miniApp = express();
  const fakeUser = { _id: new ObjectId(), role: "student", emailVerified: true };
  installGlobalSearch(
    miniApp,
    {
      companies: {
        find() {
          return {
            limit() {
              return {
                async toArray() {
                  return [{ _id: new ObjectId(), slug: "nimbus", name: "Nimbus", roles: ["SDE"] }];
                },
              };
            },
          };
        },
      },
    },
    {
      authenticate(req, res, next) {
        req.user = fakeUser;
        req.ownerId = fakeUser._id;
        next();
      },
    },
  );
  const srv = createServer(miniApp).listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(() => srv.close());
  const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/search?q=Nimbus`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(Object.keys(body.groups), ["companies"]);
  assert.equal(body.total, 1);
});

test("global search: punctuation, no matches, private filenames, membership removal, pagination, stale-response guard and Due now", async (t) => {
  const client = new MongoClient(
    process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test",
    { serverSelectionTimeoutMS: 5000 },
  );
  await client.connect();
  const db = collections(client.db(), "gsearch_" + Date.now() + "_" + Math.floor(Math.random() * 1e6) + "_");
  await ensureIndexes(db);
  const mailbox = fakeMailbox();
  const app = createApp(db, "test-jwt-secret-with-at-least-32-characters-search", mailbox, null, "56".repeat(32), null);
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
    async function send(method, p, body, signal) {
      const cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
      const res = await fetch(baseUrl + p, {
        method,
        signal,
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
    return { send, registerVerified };
  }

  const admin = browser();
  const officerA = browser();
  const alice = browser();
  const bob = browser();

  assert.equal((await alice.send("GET", "/api/search?q=test")).status, 401);

  await admin.registerVerified("admin@gs.test");
  await officerA.registerVerified("off@gs.test");
  const aliceId = await alice.registerVerified("alice@gs.test");
  await bob.registerVerified("bob@gs.test");

  await bootstrapAdmin(db, "admin@gs.test", "admin@gs.test");
  const instA = await (await admin.send("POST", "/api/admin/institutions", { name: "Search College A" })).json();
  const instB = await (await admin.send("POST", "/api/admin/institutions", { name: "Search College B" })).json();
  await admin.send("POST", "/api/admin/memberships", { email: "off@gs.test", role: "officer", status: "active", institutionId: instA.id });
  const aliceMem = await (await admin.send("POST", "/api/admin/memberships", { email: "alice@gs.test", role: "student", status: "active", institutionId: instA.id })).json();

  // Seed punctuation-heavy applications for Alice + private Due now
  for (let i = 1; i <= 7; i++) {
    assert.equal(
      (await alice.send("POST", "/api/applications", {
        company: i === 1 ? "A+B [Labs].*" : `PunctCorp ${i}`,
        role: i === 1 ? "C++ Developer" : "Developer",
        stage: "Applied",
        followUp: i === 1 ? "2020-01-01" : null,
      })).status,
      201,
    );
  }

  // Seed private document metadata for Alice
  await db.documents.insertOne({
    _id: new ObjectId(),
    ownerId: new ObjectId(aliceId),
    type: "resume",
    familyId: new ObjectId(),
    label: "Alice Confidential Resume",
    version: 1,
    immutable: true,
    originalName: "alice-secret-filename-999.pdf",
    mimeType: "application/pdf",
    size: 1000,
    sha256: "abc",
    storageKey: "never-expose-key-1234",
    createdAt: new Date(),
  });

  // Seed open & draft drives in College A and open drive in College B
  await officerA.send("POST", "/api/officer/drives", {
    institutionId: instA.id, companyName: "CampusOpenX", role: "SDE", status: "open",
  });
  await officerA.send("POST", "/api/officer/drives", {
    institutionId: instA.id, companyName: "CampusDraftSecret", role: "SDE", status: "draft",
  });
  await db.campusDrives.insertOne({
    _id: new ObjectId(), institutionId: new ObjectId(instB.id), institutionName: "Search College B",
    companyName: "CampusOtherB", role: "SDE", status: "open", createdAt: new Date(), updatedAt: new Date(),
  });

  // 1. No matches
  const none = await (await alice.send("GET", "/api/search?q=ZZZZ_NO_MATCH_999")).json();
  assert.equal(none.total, 0);

  // 2. Punctuation literal match
  const punct = await (await alice.send("GET", "/api/search?q=" + encodeURIComponent("A+B [Labs].*"))).json();
  assert.equal(punct.groups.applications.total, 1);
  assert.equal(punct.groups.applications.items[0].title, "A+B [Labs].*");

  const cpp = await (await alice.send("GET", "/api/search?q=" + encodeURIComponent("C++"))).json();
  assert.equal(cpp.groups.applications.total, 1);

  // 3. Private filenames & owner isolation
  const aliceDocSearch = await (await alice.send("GET", "/api/search?q=alice-secret-filename-999")).json();
  assert.equal(aliceDocSearch.groups.documents.total, 1);
  assert.ok(!JSON.stringify(aliceDocSearch).includes("never-expose-key-1234"));

  const bobDocSearch = await (await bob.send("GET", "/api/search?q=alice-secret-filename-999")).json();
  assert.equal(bobDocSearch.groups.documents.total, 0);
  const bobAppSearch = await (await bob.send("GET", "/api/search?q=" + encodeURIComponent("A+B"))).json();
  assert.equal(bobAppSearch.groups.applications.total, 0);

  // 4. Pagination works cleanly on applications
  const p1 = await (await alice.send("GET", "/api/search?q=PunctCorp&type=applications&page=1&limit=3")).json();
  assert.equal(p1.groups.applications.total, 6);
  assert.equal(p1.groups.applications.items.length, 3);
  assert.equal(p1.groups.applications.hasMore, true);
  const p2 = await (await alice.send("GET", "/api/search?q=PunctCorp&type=applications&page=2&limit=3")).json();
  assert.equal(p2.groups.applications.items.length, 3);
  assert.equal(p2.groups.applications.hasMore, false);

  // 5. Campus drive visibility before & after membership removal
  const beforeDrives = await (await alice.send("GET", "/api/search?q=Campus&type=drives")).json();
  assert.equal(beforeDrives.groups.drives.total, 1);
  assert.equal(beforeDrives.groups.drives.items[0].title, "CampusOpenX — SDE");

  await admin.send("PATCH", `/api/admin/memberships/${aliceMem.id}`, { status: "revoked" });
  const afterDrives = await (await alice.send("GET", "/api/search?q=Campus&type=drives")).json();
  assert.equal(afterDrives.groups.drives.total, 0);

  // 6. Stale response cancellation (AbortController discards obsolete query)
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => alice.send("GET", "/api/search?q=PunctCorp", undefined, controller.signal), { name: "AbortError" });

  // 7. Due now preserved
  const dueCheck = await (await alice.send("GET", "/api/applications?due=now&today=2026-12-23")).json();
  assert.equal(dueCheck.counts.dueNow, 1);
});
