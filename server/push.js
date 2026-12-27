import { setVapidDetails, sendNotification } from "web-push";

export function fakePush({ configured = true, publicKey = "test-public-key", failWith = null } = {}) {
  const sent = [];
  let nextError = failWith;
  return {
    configured,
    publicKey: configured ? publicKey : null,
    sent,
    setNextError(err) { nextError = err; },
    async send(subscription, payload) {
      if (!configured) return { ok: false, skipped: true };
      const err = typeof nextError === "function" ? nextError(subscription, payload) : nextError;
      if (err) {
        const statusCode = err.statusCode ?? null;
        if (statusCode === 404 || statusCode === 410) {
          return { ok: false, revoked: true, statusCode, error: err.message || "Subscription revoked" };
        }
        return { ok: false, revoked: false, statusCode, error: err.message || "Push delivery failed" };
      }
      sent.push({ endpoint: subscription.endpoint, payload });
      return { ok: true };
    },
  };
}

export function webPushAdapter(env = process.env) {
  const publicKey = (env.VAPID_PUBLIC_KEY || "").trim();
  const privateKey = (env.VAPID_PRIVATE_KEY || "").trim();
  const subject = (env.VAPID_SUBJECT || "").trim();
  if (!publicKey || !privateKey || !subject) {
    return {
      configured: false,
      publicKey: null,
      async send() { return { ok: false, skipped: true }; },
    };
  }
  try {
    setVapidDetails(subject, publicKey, privateKey);
  } catch (err) {
    console.error("Web Push disabled: invalid VAPID configuration.", err.message);
    return {
      configured: false,
      publicKey: null,
      async send() { return { ok: false, skipped: true }; },
    };
  }
  return {
    configured: true,
    publicKey,
    async send(subscription, payload) {
      try {
        await sendNotification(
          { endpoint: subscription.endpoint, keys: subscription.keys },
          JSON.stringify(payload),
          { TTL: 3600 },
        );
        return { ok: true };
      } catch (err) {
        const statusCode = err?.statusCode ?? null;
        if (statusCode === 404 || statusCode === 410) {
          return { ok: false, revoked: true, statusCode, error: "Subscription expired or revoked." };
        }
        return { ok: false, revoked: false, statusCode, error: "Push delivery failed." };
      }
    },
  };
}
