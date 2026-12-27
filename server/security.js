import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { ObjectId } from "mongodb";
import { TOTP, Secret } from "otpauth";
import QRCode from "qrcode";
import { rateLimit } from "express-rate-limit";

const hash = text => createHash("sha256").update(text).digest("hex");
const fiveMinutes = 300000;
const fail = (res, error, status = 400) => res.status(status).json({ error });

export function deviceLabel(req) {
  const ua = req.get("user-agent") || "";
  const browser = /Edg/.test(ua) ? "Edge" : /Firefox|FxiOS/.test(ua) ? "Firefox"
    : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Browser";
  const os = ua.match(/Android|iPhone|iPad|Windows|Mac OS|Linux/i)?.[0];
  return os ? browser + " on " + os : "Unknown device";
}

export function encrypt(key, id, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(String(id)));
  const data = Buffer.concat([cipher.update(secret), cipher.final()]);
  return { iv: iv.toString("hex"), data: data.toString("hex"), tag: cipher.getAuthTag().toString("hex") };
}

export function decrypt(key, id, box) {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "hex"));
  decipher.setAAD(Buffer.from(String(id)));
  decipher.setAuthTag(Buffer.from(box.tag, "hex"));
  return Buffer.concat([decipher.update(box.data, "hex"), decipher.final()]).toString();
}

function counter(key, id, box, token) {
  if (!key || typeof token !== "string" || !/^\d{6}$/.test(token)) return null;
  const secret = decrypt(key, id, box);
  const totp = new TOTP({ secret });
  const timestamp = Date.now();
  const delta = totp.validate({ token, timestamp, window: 1 });
  return delta === null ? null : totp.counter({ timestamp }) + delta;
}

export function security(app, { users, sessions, mfaChallenges }, {
  authenticate, fullSession, options, encryptionKey,
}) {
  const key = /^[a-f0-9]{64}$/i.test(encryptionKey) ? Buffer.from(encryptionKey, "hex") : null;
  const challengeCookie = { ...options, path: "/api/auth/mfa", maxAge: fiveMinutes };
  const limit = rateLimit({ windowMs: fiveMinutes, limit: 20,
    message: { error: "Too many attempts. Try again in five minutes." } });

  async function signIn(res, user, status) {
    if (!user.mfa) return fullSession(res, user, status);
    const token = randomBytes(32).toString("hex");
    await mfaChallenges.insertOne({ _id: hash(token), userId: user._id,
      version: user.sessionVersion, attempts: 0, expiresAt: new Date(Date.now() + fiveMinutes) });
    res.cookie("mfaChallenge", token, challengeCookie);
    if (status === 303) return res.redirect(303, "/?google=mfa");
    res.status(202).json({ mfaRequired: true });
  }

  app.post("/api/auth/mfa/verify", limit, async (req, res) => {
    const invalid = () => fail(res, "Invalid, used or expired code. Try the next code or sign in again.");
    const token = req.cookies.mfaChallenge;
    if (typeof token !== "string") return invalid();
    const challenge = await mfaChallenges.findOneAndUpdate(
      { _id: hash(token), attempts: { $lt: 5 }, expiresAt: { $gt: new Date() } },
      { $inc: { attempts: 1 } });
    if (!challenge) return invalid();
    const filter = { _id: challenge.userId, sessionVersion: challenge.version };
    const user = await users.findOne(filter);
    const code = req.body?.code;
    if (!user?.mfa || typeof code !== "string") return invalid();
    let update;
    if (/^[0-9a-f]{24}$/i.test(code)) {
      const digest = hash(code.toLowerCase());
      filter["mfa.recovery"] = digest;
      if (!user.mfa.recovery.includes(digest)) return invalid();
      update = { $pull: { "mfa.recovery": digest } };
    } else {
      const step = counter(key, user._id, user.mfa.box, code);
      if (step === null || step <= user.mfa.lastStep) return invalid();
      filter["mfa.lastStep"] = { $lt: step };
      update = { $set: { "mfa.lastStep": step } };
    }
    const consumed = await mfaChallenges.deleteOne({ _id: challenge._id, expiresAt: { $gt: new Date() } });
    if (!consumed.deletedCount || !(await users.updateOne(filter, update)).modifiedCount) return invalid();
    res.clearCookie("mfaChallenge", { ...options, path: challengeCookie.path });
    return fullSession(res, user, 200);
  });

  const base = "/api/me/security";
  app.use(base, authenticate);
  app.get(base, async (req, res) => {
    const rows = await sessions.find({ userId: req.ownerId, expiresAt: { $gt: new Date() } },
      { projection: { device: 1, lastActive: 1, sessionVersion: 1 } }).sort({ lastActive: -1 }).toArray();
    res.json({
      enabled: !!req.user.mfa, configured: !!key, remaining: req.user.mfa?.recovery.length,
      sessions: rows.filter(s => (s.sessionVersion ?? 0) === (req.user.sessionVersion ?? 0))
        .map(s => ({ id: s._id, current: s._id.equals(req.sessionId),
          device: s.device || "Unknown device", lastActive: s.lastActive ?? null })),
    });
  });
  app.delete(base + "/sessions/:session", async (req, res) => {
    const id = req.params.session;
    const filter = { userId: req.ownerId };
    if (id === "others") {
      const others = await sessions.find({ ...filter, _id: { $ne: req.sessionId } }, { projection: { _id: 1 } }).toArray();
      await sessions.deleteMany({ ...filter, _id: { $ne: req.sessionId } });
      for (const s of others) req.app.locals.disconnectSession?.(s._id);
    } else {
      if (!ObjectId.isValid(id)) return fail(res, "Invalid session.");
      const result = await sessions.deleteOne({ ...filter, _id: new ObjectId(id) });
      if (!result.deletedCount) return fail(res, "Session no longer exists.", 404);
      req.app.locals.disconnectSession?.(id);
    }
    res.sendStatus(204);
  });

  app.use(base + "/mfa", limit, (req, res, next) => {
    if (!req.user.emailVerified) return fail(res, "Verify your email first.", 403);
    next();
  });
  app.post(base + "/mfa/setup", async (req, res) => {
    if (!key) return fail(res, "Authenticator setup is unavailable.", 503);
    if (req.user.mfa) return fail(res, "Already enabled.", 409);
    const totp = new TOTP({ issuer: "Hirevia AI", label: req.user.email, secret: new Secret({ size: 20 }) });
    const secret = totp.secret.base32;
    const pending = { box: encrypt(key, req.ownerId, secret), expiresAt: new Date(Date.now() + 600000) };
    await sessions.updateOne({ _id: req.sessionId, userId: req.ownerId }, { $set: { pending } });
    res.json({ secret, qr: await QRCode.toDataURL(totp.toString(), { width: 256 }) });
  });

  async function change(req, res, update, recoveryCodes) {
    const user = await users.findOneAndUpdate({
      _id: req.ownerId, sessionVersion: req.user.sessionVersion ?? null,
      mfa: { $exists: !recoveryCodes },
    }, { ...update, $inc: { sessionVersion: 1 } }, { returnDocument: "after" });
    if (!user) return fail(res, "Account changed. Sign in again.", 409);
    await sessions.deleteMany({ userId: user._id, sessionVersion: { $ne: user.sessionVersion } });
    req.app.locals.disconnectUser?.(user._id);
    return fullSession(res, user, 200, { enabled: !!user.mfa, recoveryCodes });
  }
  app.post(base + "/mfa/confirm", async (req, res) => {
    const pending = req.session.pending;
    if (!pending || pending.expiresAt <= new Date() || req.user.mfa)
      return fail(res, "Start authenticator setup again.");
    const step = counter(key, req.ownerId, pending.box, req.body?.code);
    if (step === null) return fail(res, "Enter the current six-digit code.");
    const recovery = Array.from({ length: 10 }, () => randomBytes(12).toString("hex"));
    return change(req, res, { $set: { mfa: {
      box: pending.box, lastStep: step, recovery: recovery.map(hash),
    } } }, recovery);
  });
  app.post(base + "/mfa/disable", async (req, res) => {
    if (!req.user.mfa || !(req.session.authenticatedAt > new Date(Date.now() - fiveMinutes)))
      return fail(res, "Sign out and sign in again with your second factor before disabling.", 403);
    return change(req, res, { $unset: { mfa: "" } });
  });
  return signIn;
}