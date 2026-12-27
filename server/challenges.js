import { createHmac, randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import { rateLimit } from "express-rate-limit";

export const normalize = raw => typeof raw === "string" ? raw.trim().toLowerCase() : "";
export const validPassword = value => typeof value === "string" &&
  value.length >= 8 && Buffer.byteLength(value) <= 72;

export function challenges({ users, sessions }, secret, mailbox) {
  const throttle = limit => rateLimit({
    windowMs: 15 * 60000, limit,
    message: { error: "Too many requests. Try again in 15 minutes." },
  });
  const requests = throttle(12);
  const attempts = throttle(30);
  const hash = (id, purpose, code) => createHmac("sha256", secret)
    .update("shortlane:otp:" + id + ":" + purpose + ":" + code).digest("hex");
  const invalid = res => res.status(400).json({ error: "Invalid or expired code. Request a new code if needed." });

  async function send(user, purpose) {
    let code;
    do {
      code = String(randomInt(1000000)).padStart(6, "0");
    } while (["verify", "reset"].some(kind =>
      user[kind + "Challenge"]?.hash === hash(user._id, kind, code))); 
    const field = purpose + "Challenge";
    const result = await users.updateOne({
      _id: user._id,
      ...(purpose === "verify" && { emailVerified: { $ne: true } }),
      $or: [{ [field]: { $exists: false } }, { [field + ".sentAt"]: { $lte: new Date(Date.now() - 60000) } }],
    }, { $set: { [field]: {
      hash: hash(user._id, purpose, code), attempts: 0,
      sentAt: new Date(), expiresAt: new Date(Date.now() + 600000),
    } } });
    if (!result.modifiedCount) return;
    // Keep SMTP latency and delivery failures out of account discovery responses.
    Promise.resolve().then(() => mailbox.send({ to: user.email, purpose, code }))
      .catch(() => console.error("Hirevia AI email delivery failed. Check SMTP configuration."));
  }

  function routes(app, authenticate, publicUser) {
    app.post("/api/auth/resend", authenticate, requests, async (req, res) => {
      await send(req.user, "verify");
      res.json({ message: "Check your inbox. Allow a minute between requests." });
    });
    app.post("/api/auth/forgot-password", requests, async (req, res) => {
      const user = await users.findOne({ email: normalize(req.body?.email) });
      if (user) await send(user, "reset");
      res.json({ message: "If this account exists, a reset code will arrive by email. Allow a minute between requests." });
    });

    function redeem(purpose) {
      return async (req, res) => {
        const { code, password, email } = req.body || {};
        const reset = purpose === "reset";
        if (reset && !validPassword(password))
          return res.status(400).json({ error: "Use at least 8 characters and at most 72 bytes." });
        if (typeof code !== "string" || !/^\d{6}$/.test(code)) return invalid(res);
        const user = reset ? await users.findOne({ email: normalize(email) }) : req.user;
        if (!user) return invalid(res);
        const field = purpose + "Challenge";
        const expected = hash(user._id, purpose, code);
        const filter = {
          _id: user._id,
          [field + ".attempts"]: { $lt: 5 },
          [field + ".hash"]: user[field]?.hash,
        };
        if (!user[field]) return invalid(res);
        if (user[field].hash !== expected) {
          await users.updateOne({ ...filter, [field + ".expiresAt"]: { $gt: new Date() } },
            { $inc: { [field + ".attempts"]: 1 } });
          return invalid(res);
        }
        const change = reset ? {
          $set: { passwordHash: await bcrypt.hash(password, 12) },
          $inc: { sessionVersion: 1 },
          $unset: { resetChallenge: "", verifyChallenge: "" },
        } : { $set: { emailVerified: true }, $unset: { verifyChallenge: "" } };
        const updated = await users.findOneAndUpdate({
          ...filter, [field + ".expiresAt"]: { $gt: new Date() },
        }, change, { returnDocument: "after" });
        if (!updated) return invalid(res);
        if (!reset) return res.json(publicUser(updated));
        await sessions.deleteMany({ userId: user._id, sessionVersion: { $ne: updated.sessionVersion } });
        res.json({ message: "Password changed. Sign in with your new password." });
      };
    }
    app.post("/api/auth/verify-email", authenticate, attempts, redeem("verify"));
    app.post("/api/auth/reset-password", attempts, redeem("reset"));
  }
  return { send, routes };
}
