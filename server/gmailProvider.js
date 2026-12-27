import { OAuth2Client } from "google-auth-library";

export const gmailCallback = "/api/auth/gmail/callback";
export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const gmailApi = "https://gmail.googleapis.com/gmail/v1/users/me";

function decodeBase64Url(value) {
  if (typeof value !== "string" || !value) return "";
  try {
    return Buffer.from(value.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString("utf8");
  } catch {
    return "";
  }
}

function headerValue(headers, name) {
  const lower = name.toLowerCase();
  const match = Array.isArray(headers) ? headers.find((h) => h?.name?.toLowerCase() === lower) : null;
  return typeof match?.value === "string" ? match.value : "";
}

function extractBody(payload) {
  if (!payload || typeof payload !== "object") return "";
  if (payload.mimeType === "text/plain" && payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }
  if (Array.isArray(payload.parts)) {
    for (const part of payload.parts) {
      if (part?.mimeType === "text/plain" && part.body?.data) {
        return decodeBase64Url(part.body.data);
      }
    }
    for (const part of payload.parts) {
      const nested = extractBody(part);
      if (nested) return nested;
    }
  }
  if (payload.body?.data) return decodeBase64Url(payload.body.data);
  return "";
}

export function isRevokedError(err) {
  const status = err?.response?.status ?? err?.status ?? err?.code;
  const message = String(err?.response?.data?.error || err?.message || "").toLowerCase();
  return status === 401 || message.includes("invalid_grant") || message.includes("revoked");
}

export function gmailProvider(env = process.env) {
  const {
    GOOGLE_CLIENT_ID: clientId,
    GOOGLE_CLIENT_SECRET: clientSecret,
    GOOGLE_GMAIL_REDIRECT_URI: redirectUri,
    GMAIL_ENCRYPTION_KEY: key,
  } = env;
  if (!clientId || !clientSecret || !/^[a-f0-9]{64}$/i.test(key || "") || !URL.canParse(redirectUri || "")) {
    return null;
  }
  const url = new URL(redirectUri);
  const local = env.NODE_ENV !== "production" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (redirectUri !== url.origin + gmailCallback ||
      !(url.protocol === "https:" || (local && url.protocol === "http:"))) {
    return null;
  }

  const client = () => new OAuth2Client({ clientId, clientSecret, redirectUri });
  return {
    redirectUri,
    scope: GMAIL_READONLY_SCOPE,
    key: Buffer.from(key, "hex"),
    authorize: (params) =>
      client().generateAuthUrl({
        ...params,
        redirect_uri: redirectUri,
        scope: ["openid", GMAIL_READONLY_SCOPE],
        access_type: "offline",
        prompt: "consent select_account",
      }),
    async exchange(code, codeVerifier, nonce) {
      const auth = client();
      const { tokens } = await auth.getToken({ code, codeVerifier, redirect_uri: redirectUri });
      const ticket = await auth.verifyIdToken({ idToken: tokens.id_token, audience: clientId });
      const claims = ticket.getPayload();
      const granted = typeof tokens.scope === "string" ? tokens.scope.split(" ") : [];
      if (!claims?.sub || claims.nonce !== nonce || !granted.includes(GMAIL_READONLY_SCOPE) || !tokens.refresh_token) {
        throw Error("Gmail read-only consent incomplete");
      }
      auth.setCredentials(tokens);
      const { data } = await auth.request({ url: gmailApi + "/profile", timeout: 10000, retry: false });
      if (!data.emailAddress) throw Error("Gmail profile unavailable");
      return { subject: claims.sub, refresh: tokens.refresh_token, address: data.emailAddress };
    },
    async listLabels(refresh) {
      const auth = client();
      auth.setCredentials({ refresh_token: refresh });
      const { data } = await auth.request({ url: gmailApi + "/labels", method: "GET", timeout: 10000, retry: false });
      return (data?.labels || [])
        .filter((l) => typeof l?.id === "string" && typeof l?.name === "string")
        .map((l) => ({ id: l.id, name: l.name, type: l.type || "user" }));
    },
    async listMessages(refresh, { labelIds = [], query = "", maxResults = 25 } = {}) {
      const auth = client();
      auth.setCredentials({ refresh_token: refresh });
      const params = new URLSearchParams();
      params.set("maxResults", String(Math.min(Math.max(1, maxResults), 25)));
      if (query) params.set("q", query);
      for (const id of labelIds) params.append("labelIds", id);
      const { data } = await auth.request({
        url: gmailApi + "/messages?" + params.toString(),
        method: "GET",
        timeout: 15000,
        retry: false,
      });
      return (data?.messages || []).map((m) => m.id).filter((id) => typeof id === "string");
    },
    async getMessage(refresh, messageId) {
      const auth = client();
      auth.setCredentials({ refresh_token: refresh });
      const { data } = await auth.request({
        url: gmailApi + "/messages/" + encodeURIComponent(messageId),
        method: "GET",
        params: { format: "full" },
        timeout: 15000,
        retry: false,
      });
      const headers = data?.payload?.headers || [];
      const internalDate = Number(data?.internalDate);
      return {
        messageId: data?.id || messageId,
        unread: data.labelIds?.includes("UNREAD") ?? false,
        subject: headerValue(headers, "Subject"),
        from: headerValue(headers, "From"),
        date: Number.isFinite(internalDate) ? new Date(internalDate) : new Date(),
        textBody: extractBody(data?.payload).slice(0, 4000) || (typeof data?.snippet === "string" ? data.snippet : ""),
      };
    },
    async revoke(refresh) {
      if (!refresh) return;
      try {
        await client().revokeToken(refresh);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function fakeGmailProvider({
  redirectUri = "http://127.0.0.1:3000" + gmailCallback,
  key = Buffer.from("cd".repeat(32), "hex"),
  labels = [
    { id: "Label_Jobs", name: "Jobs", type: "user" },
    { id: "INBOX", name: "INBOX", type: "system" },
  ],
  messages = [],
} = {}) {
  const revoked = [];
  let revokedError = false;
  let storedMessages = [...messages];
  return {
    redirectUri,
    scope: GMAIL_READONLY_SCOPE,
    key,
    revoked,
    setMessages(next) { storedMessages = [...next]; },
    setRevoked(flag) { revokedError = Boolean(flag); },
    authorize: (params) =>
      "https://accounts.google.test/o/oauth2/v2/auth?" +
      new URLSearchParams({ ...params, scope: "openid " + GMAIL_READONLY_SCOPE, redirect_uri: redirectUri }),
    async exchange(code) {
      if (code === "bad-code") throw Error("Invalid code");
      return { subject: "gmail-sub-" + code, refresh: "refresh-" + code };
    },
    async listLabels() {
      if (revokedError) throw Object.assign(Error("invalid_grant"), { status: 401 });
      return labels;
    },
    async listMessages(_refresh, { labelIds = [], query = "" } = {}) {
      if (revokedError) throw Object.assign(Error("invalid_grant"), { status: 401 });
      return storedMessages
        .filter((m) => {
          if (labelIds.length && !(m.labelIds || []).some((l) => labelIds.includes(l))) return false;
          if (query) {
            const hay = `${m.subject || ""} ${m.from || ""} ${m.textBody || ""}`.toLowerCase();
            if (!hay.includes(query.toLowerCase())) return false;
          }
          return true;
        })
        .map((m) => m.messageId);
    },
    async getMessage(_refresh, messageId) {
      if (revokedError) throw Object.assign(Error("invalid_grant"), { status: 401 });
      const found = storedMessages.find((m) => m.messageId === messageId);
      if (!found) throw Object.assign(Error("Not found"), { status: 404 });
      return {
        messageId: found.messageId,
        subject: found.subject || "",
        from: found.from || "",
        date: found.date ? new Date(found.date) : new Date(),
        textBody: found.textBody || "",
      };
    },
    async revoke(refresh) {
      revoked.push(refresh);
    },
  };
}
