import net from "node:net";

const DEFAULT_TTL_MS = 30_000;
const DEFAULT_MAX_ENTRIES = 500;

export function namespaceForKey(key) {
  if (typeof key !== "string") return "";
  const parts = key.split(":");
  if (parts.length >= 2) return `${parts[0]}:${parts[1]}:`;
  return key;
}

export function memoryCache({ maxEntries = DEFAULT_MAX_ENTRIES, defaultTtlMs = DEFAULT_TTL_MS } = {}) {
  const store = new Map();
  const versions = new Map();
  let stats = { hits: 0, misses: 0, sets: 0, staleSkips: 0, invalidations: 0, errors: 0 };

  function pruneExpired(now) {
    for (const [key, entry] of store) {
      if (entry.expiresAt <= now) store.delete(key);
    }
  }

  return {
    backend: "memory",
    isAvailable: () => true,
    stats: () => ({ ...stats, size: store.size }),
    captureVersion(prefix) {
      return versions.get(prefix) || 0;
    },
    async get(key) {
      const now = Date.now();
      const entry = store.get(key);
      if (!entry || entry.expiresAt <= now) {
        if (entry) store.delete(key);
        stats.misses += 1;
        return null;
      }
      // Refresh LRU order
      store.delete(key);
      store.set(key, entry);
      stats.hits += 1;
      return JSON.parse(entry.json);
    },
    async set(key, value, ttlMs = defaultTtlMs, options = null) {
      if (options?.prefix !== undefined && options?.expectedVersion !== undefined) {
        const currentVersion = versions.get(options.prefix) || 0;
        if (currentVersion !== options.expectedVersion) {
          stats.staleSkips += 1;
          return false;
        }
      }
      const now = Date.now();
      const boundedTtl = Math.min(Math.max(Number(ttlMs) || defaultTtlMs, 1000), 300_000);
      if (store.size >= maxEntries) {
        pruneExpired(now);
        while (store.size >= maxEntries) {
          const oldest = store.keys().next().value;
          if (oldest === undefined) break;
          store.delete(oldest);
        }
      }
      store.set(key, { json: JSON.stringify(value), expiresAt: now + boundedTtl });
      stats.sets += 1;
      return true;
    },
    async invalidatePrefix(prefix) {
      if (typeof prefix !== "string" || !prefix) return 0;
      versions.set(prefix, (versions.get(prefix) || 0) + 1);
      let removed = 0;
      for (const key of [...store.keys()]) {
        if (key.startsWith(prefix)) {
          store.delete(key);
          removed += 1;
        }
      }
      stats.invalidations += removed;
      return removed;
    },
    async close() {
      store.clear();
      versions.clear();
    },
  };
}

// Byte-accurate RESP2 encoder & single-reply parser (handles multi-byte UTF-8 and AUTH errors).
function encodeResp(args) {
  const parts = [`*${args.length}\r\n`];
  for (const arg of args) {
    const buf = Buffer.from(String(arg), "utf8");
    parts.push(`$${buf.length}\r\n`, buf, "\r\n");
  }
  return Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p, "utf8"))));
}

function parseRespReply(buf, offset = 0) {
  if (offset >= buf.length) return null;
  const lineEnd = buf.indexOf("\r\n", offset);
  if (lineEnd === -1) return null;
  const type = String.fromCharCode(buf[offset]);
  const line = buf.subarray(offset + 1, lineEnd).toString("utf8");
  const next = lineEnd + 2;

  if (type === "+") return { value: line, next, isError: false };
  if (type === "-") return { value: new Error(line), next, isError: true };
  if (type === ":") return { value: Number(line), next, isError: false };
  if (type === "$") {
    const byteLen = Number(line);
    if (!Number.isInteger(byteLen)) return { value: new Error("Malformed RESP bulk length."), next, isError: true };
    if (byteLen === -1) return { value: null, next, isError: false };
    const endByte = next + byteLen;
    if (buf.length < endByte + 2) return null; // Wait for full byte payload + CRLF
    const value = buf.subarray(next, endByte).toString("utf8");
    return { value, next: endByte + 2, isError: false };
  }
  return { value: line, next, isError: false };
}

function sendRedisCommand(config, args, timeoutMs = 400) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: config.host, port: config.port });
    const chunks = [];
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(val);
    };
    socket.setTimeout(timeoutMs, () => done(new Error("Redis command timeout.")));
    socket.on("error", (err) => done(err));
    socket.on("connect", () => {
      if (config.password) socket.write(encodeResp(["AUTH", config.password]));
      socket.write(encodeResp(args));
    });
    socket.on("data", (chunk) => {
      chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      let offset = 0;
      if (config.password) {
        const authReply = parseRespReply(buf, offset);
        if (!authReply) return;
        if (authReply.isError) return done(authReply.value);
        offset = authReply.next;
      }
      const reply = parseRespReply(buf, offset);
      if (!reply) return;
      if (reply.isError) return done(reply.value);
      done(null, reply.value);
    });
  });
}

export function createCache(env = process.env, { defaultTtlMs = DEFAULT_TTL_MS, maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
  const fallback = memoryCache({ maxEntries, defaultTtlMs });
  const rawUrl = typeof env.REDIS_URL === "string" ? env.REDIS_URL.trim() : "";
  if (!rawUrl) return fallback;

  let config;
  try {
    const parsed = new URL(rawUrl);
    if (!["redis:", "rediss:"].includes(parsed.protocol)) return fallback;
    config = {
      host: parsed.hostname || "127.0.0.1",
      port: Number(parsed.port || 6379),
      password: parsed.password ? decodeURIComponent(parsed.password) : "",
    };
  } catch {
    return fallback;
  }

  let redisDownUntil = 0;
  let errors = 0;

  async function tryRedis(args) {
    if (Date.now() < redisDownUntil) return { ok: false };
    try {
      const value = await sendRedisCommand(config, args);
      return { ok: true, value };
    } catch {
      errors += 1;
      redisDownUntil = Date.now() + 15_000;
      return { ok: false };
    }
  }

  async function versionedRedisKey(key) {
    const ns = namespaceForKey(key);
    const vRes = await tryRedis(["GET", ns + "__v"]);
    if (!vRes.ok) return null;
    const ver = vRes.value === null ? "0" : String(vRes.value);
    return `${ns}v${ver}:${key}`;
  }

  return {
    backend: "redis-with-memory-fallback",
    isAvailable: () => Date.now() >= redisDownUntil,
    stats: () => ({ ...fallback.stats(), redisErrors: errors, redisHealthy: Date.now() >= redisDownUntil }),
    captureVersion(prefix) {
      return fallback.captureVersion(prefix);
    },
    async get(key) {
      const vKey = await versionedRedisKey(key);
      if (vKey) {
        const res = await tryRedis(["GET", vKey]);
        if (res.ok && res.value !== null) {
          try { return JSON.parse(res.value); } catch { /* ignore corrupt entry */ }
        }
      }
      return fallback.get(key);
    },
    async set(key, value, ttlMs = defaultTtlMs, options = null) {
      if (options?.prefix !== undefined && options?.expectedVersion !== undefined) {
        const stored = await fallback.set(key, value, ttlMs, options);
        if (!stored) return false;
      } else {
        await fallback.set(key, value, ttlMs);
      }
      const vKey = await versionedRedisKey(key);
      if (vKey) {
        const sec = Math.max(1, Math.min(Math.round((ttlMs || defaultTtlMs) / 1000), 300));
        await tryRedis(["SET", vKey, JSON.stringify(value), "EX", String(sec)]);
      }
      return true;
    },
    async invalidatePrefix(prefix) {
      const removed = await fallback.invalidatePrefix(prefix);
      // Atomic O(1) namespace invalidation in Redis via version increment (no SCAN required).
      await tryRedis(["INCR", prefix + "__v"]);
      return removed;
    },
    async close() {
      await fallback.close();
    },
  };
}

// Fail-open helper wrappers so cache errors never break application requests.
export function safeCacheCaptureVersion(cache, prefix) {
  if (!cache || typeof cache.captureVersion !== "function") return null;
  try {
    return cache.captureVersion(prefix);
  } catch {
    return null;
  }
}

export async function safeCacheGet(cache, key) {
  if (!cache) return null;
  try {
    return await cache.get(key);
  } catch {
    return null;
  }
}

export async function safeCacheSet(cache, key, value, ttlMs, versionGuard = null) {
  if (!cache) return;
  try {
    await cache.set(key, value, ttlMs, versionGuard);
  } catch {
    // Non-fatal fallback
  }
}

export async function safeCacheInvalidate(cache, prefix) {
  if (!cache) return;
  try {
    await cache.invalidatePrefix(prefix);
  } catch {
    // Non-fatal fallback
  }
}
