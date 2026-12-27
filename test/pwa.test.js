import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pub = (name) => path.join(root, "public", name);

test("PWA manifest, original PNG/SVG icons, and index.html metadata satisfy installability checks", () => {
  const manifest = JSON.parse(readFileSync(pub("manifest.webmanifest"), "utf8"));
  const html = readFileSync(path.join(root, "index.html"), "utf8");

  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.id);
  assert.ok(manifest.name);
  assert.ok(manifest.short_name);
  assert.ok(manifest.theme_color);
  assert.ok(manifest.background_color);

  const sizes = manifest.icons.map((i) => i.sizes);
  assert.ok(sizes.includes("192x192"));
  assert.ok(sizes.includes("512x512"));
  assert.ok(manifest.icons.some((i) => i.purpose === "maskable"));

  for (const icon of manifest.icons) {
    const filePath = pub(icon.src.replace(/^\//, ""));
    assert.ok(existsSync(filePath), `Missing icon file ${icon.src}`);
    if (icon.type === "image/png") {
      const buf = readFileSync(filePath);
      assert.deepEqual([...buf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], `${icon.src} must be valid PNG`);
    }
  }

  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon" href="\/icon-192\.png"/);
});

test("service worker precaches static shell only, serves offline fallback, blocks private caching, and preserves push", () => {
  const sw = readFileSync(pub("sw.js"), "utf8");
  const offline = readFileSync(pub("offline.html"), "utf8");

  assert.match(offline, /You are offline/i);
  assert.match(sw, /"\/offline\.html"/);
  assert.match(sw, /startsWith\("\/api\/"\)/);
  assert.match(sw, /startsWith\("\/socket\.io\/"\)/);
  assert.match(sw, /headers\.has\("Authorization"\)/);
  assert.match(sw, /no-store/);
  assert.match(sw, /private/);
  assert.match(sw, /Set-Cookie/);

  // Navigate requests must NOT be stored into cache (prevents personalized HTML leakage)
  const navBlock = sw.match(/if \(request\.mode === "navigate"\) \{([\s\S]*?)return;/);
  assert.ok(navBlock, "navigate handler required");
  assert.ok(!navBlock[1].includes("cache.put"), "navigate HTML must never be cached");
  assert.match(navBlock[1], /caches\.match\("\/offline\.html"\)/);

  // Controlled update recovery (no auto skipWaiting inside install handler)
  const installBlock = sw.match(/addEventListener\("install",[\s\S]*?\}\);/);
  assert.ok(installBlock);
  assert.ok(!installBlock[0].includes("self.skipWaiting()"), "install must wait for user-confirmed update");
  assert.match(sw, /data\.type === "SKIP_WAITING"/);
  assert.match(sw, /data\.type === "CLEAR_CACHE"/);

  // Web Push handlers preserved
  assert.match(sw, /addEventListener\("push"/);
  assert.match(sw, /addEventListener\("notificationclick"/);
  assert.match(sw, /safePath/);
});

test("clearClientUserData isolates a second account on the same device while preserving theme", async () => {
  const { clearClientUserData } = await import("../src/pwa.js");
  const localMap = new Map([
    ["shortlane-theme", "dark"],
    ["shortlane-draft-secret", "alice-private-draft"],
    ["shortlane-account", "1"],
  ]);
  const sessionMap = new Map([["temp-token", "alice-session"]]);
  const deletedCaches = [];

  globalThis.localStorage = {
    get length() { return localMap.size; },
    key: (i) => [...localMap.keys()][i] ?? null,
    getItem: (k) => localMap.get(k) ?? null,
    setItem: (k, v) => localMap.set(k, String(v)),
    removeItem: (k) => localMap.delete(k),
  };
  globalThis.sessionStorage = {
    clear: () => sessionMap.clear(),
  };
  globalThis.caches = {
    keys: async () => ["shortlane-static-v2", "old-cache"],
    delete: async (k) => { deletedCaches.push(k); return true; },
  };

  try {
    await clearClientUserData();
    assert.equal(localMap.get("shortlane-theme"), "dark");
    assert.equal(localMap.has("shortlane-draft-secret"), false);
    assert.notEqual(localMap.get("shortlane-account"), "1");
    assert.equal(sessionMap.size, 0);
    assert.deepEqual(deletedCaches.sort(), ["old-cache", "shortlane-static-v2"]);
  } finally {
    delete globalThis.localStorage;
    delete globalThis.sessionStorage;
    delete globalThis.caches;
  }
});

test("activation removes only obsolete Hirevia static caches", async () => {
  const { runInNewContext } = await import("node:vm");
  const events = {}, removed = [];
  runInNewContext(readFileSync(pub("sw.js"), "utf8"), {
    self: { addEventListener(name, handler) { events[name] = handler; }, clients: { claim() {} } },
    caches: {
      keys: async () => ["other-app", "hirevia-static-v0", "hirevia-static-v1"],
      delete: async key => removed.push(key)
    }
  });
  let activation;
  events.activate({ waitUntil(promise) { activation = promise; } });
  await activation;
  assert.deepEqual(removed, ["hirevia-static-v0"]);
});
