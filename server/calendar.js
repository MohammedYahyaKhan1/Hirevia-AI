import { createHash, randomBytes } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { encrypt } from "./security.js";
import { matchesOrigin } from "./google.js";
import { callback } from "./calendarGoogle.js";
import { queued } from "./calendarSync.js";

const random = () => randomBytes(32).toString("base64url");
const hash = value => createHash("sha256").update(value).digest("base64url");
const path = "/api/calendar";

export function installCalendar(app, { users, sessions, oauthFlows, interviews }, provider) {
  const redirect = provider && new URL(provider.redirectUri);
  const cookie = { path: callback, httpOnly: true, sameSite: "lax", secure: redirect?.protocol === "https:" };
  const limit = rateLimit({ windowMs: 300000, limit: 15, message: { error: "Try again in five minutes." } });
  app.get(path, async (req, res) => {
    const { calendar } = req.user;
    const items = calendar ? await interviews.find({ ownerId: req.ownerId, "sync.generation": calendar.generation },
      { projection: { round: 1, status: 1, start: 1, "sync.state": 1 } }).sort({ start: -1 }).toArray() : [];
    res.json({ enabled: matchesOrigin(req, redirect), connected: !!calendar, expired: !!calendar?.expired,
      jobs: items.map(({ _id, round, status, start, sync }) => ({ id: _id, round, status, start, state: sync.state })) });
  });

  app.post(path + "/connect", limit, async (req, res) => {
    if (!matchesOrigin(req, redirect) || (req.get("origin") && req.get("origin") !== redirect.origin))
      return res.status(503).json({ error: "Calendar sync is not configured for this origin." });
    const state = random(), browser = random(), verifier = random(), nonce = random();
    await oauthFlows.insertOne({ _id: hash(state), browser: hash(browser), verifier, nonce,
      userId: req.ownerId, sessionId: req.sessionId, revision: req.user.calendarRevision ?? null,
      redirectUri: provider.redirectUri, expiresAt: new Date(Date.now() + 300000) });
    res.cookie("calendarFlow", browser, { ...cookie, maxAge: 300000 });
    res.json({ url: provider.authorize({ state, nonce, code_challenge: hash(verifier), code_challenge_method: "S256" }) });
  });

  app.get(callback, async (req, res) => {
    res.set("Referrer-Policy", "no-referrer");
    const finish = result => res.redirect(303, "/?calendar=" + result);
    const { state, code, error } = req.query;
    const browser = req.cookies.calendarFlow;
    if (!matchesOrigin(req, redirect) || req.originalUrl.split("?")[0] !== callback ||
        typeof state !== "string" || typeof browser !== "string" || "redirect_uri" in req.query)
      return finish("invalid");
    const flow = await oauthFlows.findOneAndDelete({ _id: hash(state), browser: hash(browser),
      redirectUri: provider.redirectUri, expiresAt: { $gt: new Date() } });
    if (!flow) return finish("invalid");
    res.clearCookie("calendarFlow", cookie);
    if (error === "access_denied") return finish("cancelled");
    if (error || typeof code !== "string" || !code) return finish("invalid");
    let tokens;
    try { tokens = await provider.exchange(code, flow.verifier, flow.nonce); }
    catch { return finish("invalid"); }
    const ownerId = flow.userId;
    const session = await sessions.findOne({ _id: flow.sessionId, userId: ownerId, expiresAt: { $gt: new Date() } });
    if (!session || !tokens?.subject || !tokens.refresh) return finish("invalid");
    const generation = random();
    const calendar = { generation, box: encrypt(provider.key, "calendar:" + ownerId, tokens.refresh) };
    const calendarAccount = hash(tokens.subject);
    const result = await users.updateOne({
      _id: ownerId, role: "student", emailVerified: true, calendarRevision: flow.revision,
      sessionVersion: session.sessionVersion || { $in: [null, 0] }, calendarAccount: { $in: [null, calendarAccount] },
    }, { $set: { calendar, calendarAccount, calendarRevision: generation } });
    if (!result.matchedCount) return finish("mismatch");
    await interviews.updateMany({ ownerId, $or: [{ status: { $ne: "Cancelled" } },
      { externalEventId: { $exists: true } }] }, { $set: queued(calendar) });
    return finish("connected");
  });

  app.post(path + "/retry", limit, async (req, res) => {
    const { calendar } = req.user;
    if (!provider || !calendar || calendar.expired)
      return res.status(409).json({ error: "Reconnect Google Calendar first." });
    await interviews.updateMany({ ownerId: req.ownerId, "sync.generation": calendar.generation,
      "sync.state": "failed" }, { $set: queued(calendar) });
    res.sendStatus(204);
  });

  app.post(path + "/disconnect", async (req, res) => {
    const result = await users.updateOne({ _id: req.ownerId, calendarRevision: req.user.calendarRevision ?? null },
      { $unset: { calendar: "" }, $set: { calendarRevision: random() } });
    if (!result.matchedCount) return res.status(409).json({ error: "Connection changed. Refresh and retry." });
    if (req.user.calendar) await interviews.updateMany({ ownerId: req.ownerId,
      "sync.generation": req.user.calendar.generation }, { $unset: { sync: "" } });
    res.sendStatus(204);
  });
}
