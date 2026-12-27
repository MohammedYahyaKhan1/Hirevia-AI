import { OAuth2Client } from "google-auth-library";

export const callback = "/api/auth/calendar/callback";
const scope = "https://www.googleapis.com/auth/calendar.events.owned";
const events = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

export function calendarGoogle(env = process.env) {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret,
    GOOGLE_CALENDAR_REDIRECT_URI: redirectUri, CALENDAR_ENCRYPTION_KEY: key } = env;
  if (!clientId || !clientSecret || !/^[a-f0-9]{64}$/i.test(key) || !URL.canParse(redirectUri)) return null;
  const url = new URL(redirectUri);
  const local = env.NODE_ENV !== "production" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (redirectUri !== url.origin + callback ||
      !(url.protocol === "https:" || (local && url.protocol === "http:"))) return null;

  const client = () => new OAuth2Client({ clientId, clientSecret, redirectUri });
  return {
    redirectUri, key: Buffer.from(key, "hex"),
    authorize: params => client().generateAuthUrl({ ...params, redirect_uri: redirectUri,
      scope: ["openid", scope], access_type: "offline", prompt: "consent select_account" }),
    async exchange(code, codeVerifier, nonce) {
      const auth = client();
      const { tokens } = await auth.getToken({ code, codeVerifier, redirect_uri: redirectUri });
      const ticket = await auth.verifyIdToken({ idToken: tokens.id_token, audience: clientId });
      const claims = ticket.getPayload();
      if (!claims?.sub || claims.nonce !== nonce || !tokens.scope?.split(" ").includes(scope) ||
          !tokens.refresh_token) throw Error("Calendar consent incomplete");
      return { subject: claims.sub, refresh: tokens.refresh_token };
    },
    async send(refresh, method, id, data) {
      const auth = client();
      auth.setCredentials({ refresh_token: refresh });
      const url = events + (method === "POST" ? "" : "/" + encodeURIComponent(id));
      await auth.request({ url, method, data, params: { sendUpdates: "none" }, timeout: 15000, retry: false });
    },
  };
}
