import { OAuth2Client } from "google-auth-library";
import { randomBytes, createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { normalize } from "./challenges.js";

const base = "/api/auth/google";
const callback = base + "/callback";
const random = () => randomBytes(32).toString("base64url");
const sha = value => createHash("sha256").update(value).digest("base64url");
const expiry = () => new Date(Date.now() + 300000);

export function matchesOrigin(req, redirect) {
  const localProxy = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
  const protocol = (localProxy && req.get("x-forwarded-proto")) || req.protocol;
  return !!redirect && protocol + "://" + req.get("host") === redirect.origin;
}

export function googleProvider(env = process.env) {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret,
    GOOGLE_REDIRECT_URI: redirectUri } = env;
  if (!clientId || !clientSecret || !redirectUri || !URL.canParse(redirectUri)) return null;
  const url = new URL(redirectUri);
  const local = env.NODE_ENV !== "production" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (redirectUri !== url.origin + callback ||
      !(url.protocol === "https:" || (local && url.protocol === "http:"))) return null;
  const client = new OAuth2Client({ clientId, clientSecret, redirectUri });
  return {
    clientId, redirectUri,
    authorize: params => client.generateAuthUrl({
      ...params, redirect_uri: redirectUri, scope: ["openid", "email"], prompt: "select_account",
    }),
    async exchange(code, codeVerifier) {
      const { tokens } = await client.getToken({ code, codeVerifier, redirect_uri: redirectUri });
      const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: clientId });
      return ticket.getPayload();
    },
  };
}

export function googleRoutes(app, provider, { users, sessions, oauthFlows }, {
  authenticate, limit, signIn, publicUser,
}) {
  const redirect = provider && new URL(provider.redirectUri);
  function enabled(req) {
    // Express listens only on loopback. The HTTPS proxy must overwrite this header.
    return matchesOrigin(req, redirect);
  }
  const cookie = { path: callback, httpOnly: true, sameSite: "lax", secure: redirect?.protocol === "https:" };
  app.locals.googleEnabled=enabled;
  app.get(base + "/config", (req, res) => res.json({ enabled: enabled(req) }));

  async function start(req, res) {
    if (!enabled(req) || (req.get("origin") && req.get("origin") !== redirect.origin))
      return res.status(503).json({ error: "Configure Google sign-in for this origin." });
    if (req.user && (!req.user.emailVerified || req.user.googleSub))
      return res.status(403).json({ error: "This account cannot link Google." });
    const state = random(), nonce = random(), verifier = random(), browser = random();
    await oauthFlows.insertOne({
      _id: sha(state), browser: sha(browser), nonce, verifier, expiresAt: expiry(),
      redirectUri: provider.redirectUri, sessionId: req.sessionId, userId: req.ownerId,
    });
    res.cookie("googleFlow", browser, { ...cookie, maxAge: 300000 });
    res.json({ url: provider.authorize({ state, nonce,
      code_challenge: sha(verifier), code_challenge_method: "S256" }) });
  }
  app.post(base + "/start", limit, start);
  app.post(base + "/link", authenticate, limit, start);

  app.get(callback, async (req, res) => {
    res.set("Referrer-Policy", "no-referrer");
    const finish = result => res.redirect(303, "/?google=" + result);
    const { state, code, error } = req.query;
    const browser = req.cookies.googleFlow;
    if (!enabled(req) || req.originalUrl.split("?")[0] !== callback ||
        typeof state !== "string" || typeof browser !== "string" ||
        "redirect_uri" in req.query) return finish("invalid");
    const flow = await oauthFlows.findOneAndDelete({
      _id: sha(state), browser: sha(browser), expiresAt: { $gt: new Date() },
      redirectUri: provider.redirectUri,
    });
    if (!flow) return finish("invalid");
    res.clearCookie("googleFlow", cookie);
    if (error === "access_denied") return finish("cancelled");
    if (error || typeof code !== "string" || !code) return finish("invalid");
    let claims;
    try {
      claims = await provider.exchange(code, flow.verifier);
    } catch {
      return finish("invalid");
    }
    const email = normalize(claims?.email);
    if (!["accounts.google.com", "https://accounts.google.com"].includes(claims?.iss) ||
        claims.aud !== provider.clientId || claims.nonce !== flow.nonce ||
        (claims.azp && claims.azp !== provider.clientId) ||
        typeof claims.sub !== "string" || !claims.sub || claims.email_verified !== true ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return finish("invalid");
    const googleSub = claims.sub;
    if (flow.sessionId) {
      if (!await users.findOne({ _id: flow.userId, email, emailVerified: true })) return finish("mismatch");
      const result = await sessions.updateOne({
        _id: flow.sessionId, userId: flow.userId, expiresAt: { $gt: new Date() },
      }, { $set: { pendingGoogle: { googleSub, email, expiresAt: expiry() } } });
      return finish(result.matchedCount ? "confirm" : "invalid");
    }
    let user = await users.findOne({ googleSub });
    if (!user) {
      user = { _id: new ObjectId(), email, googleSub, role: "student", emailVerified: true };
      try {
        await users.insertOne(user);
      } catch (err) {
        if (err.code === 11000) return finish("existing");
        throw err;
      }
    }
    return signIn(res, user, 303);
  });

  app.post(base + "/confirm", authenticate, async (req, res) => {
    const conflict = () => res.status(409).json({ error: "Use the same verified email and an unlinked Google account. Try linking again." });
    if (req.body?.confirm !== true || !req.user.emailVerified) return conflict();
    const session = await sessions.findOneAndUpdate({
      _id: req.sessionId, userId: req.ownerId, "pendingGoogle.email": req.user.email,
      "pendingGoogle.expiresAt": { $gt: new Date() },
    }, { $unset: { pendingGoogle: "" } });
    if (!session) return conflict();
    try {
      const user = await users.findOneAndUpdate(
        { _id: req.ownerId, googleSub: { $exists: false } },
        { $set: { googleSub: session.pendingGoogle.googleSub } }, { returnDocument: "after" });
      return user ? res.json(publicUser(user)) : conflict();
    } catch (err) {
      if (err.code === 11000) return conflict();
      throw err;
    }
  });
  app.post(base + "/unlink", authenticate, async (req, res) => {
    const user = await users.findOneAndUpdate({
      _id: req.ownerId, googleSub: { $type: "string" }, passwordHash: { $type: "string", $ne: "" },
    }, { $unset: { googleSub: "" } }, { returnDocument: "after" });
    if (!user) return res.status(409).json({ error: "Set a password before unlinking Google." });
    res.json(publicUser(user));
  });
}
