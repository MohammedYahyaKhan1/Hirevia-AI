import { withInvalidation } from "./invalidation.js";
import React, { useEffect, useState } from "react";
import { BRAND, pageTitle } from "../branding.js";
import { BrandLogo } from "./brand-logo.jsx";
import { Eye, EyeOff } from "lucide-react";

let refreshing;
export async function api(path, method = "GET", body, retry = true, key, signal) {
  const response = await fetch("/api/" + path, {
    method, signal: method === "GET" && !path.startsWith("exports/") && AbortSignal.timeout && AbortSignal.any
      ? AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(30000)]) : signal,
    headers: { "Content-Type": "application/json", "X-Shortlane": "1", ...(key && { "Idempotency-Key": key }) },
    body: JSON.stringify(body),
  });
  if (response.status === 204) return;
  if (response.status === 401 && retry) {
    refreshing ??= api("auth/refresh", "POST", undefined, false)
      .finally(() => { refreshing = null; });
    await refreshing;
    return api(path, method, body, false, key, signal);
  }
  if (response.ok && path.startsWith("exports/")) return response.blob();
  const result = await response.json();
  if (!response.ok) throw Object.assign(Error(result.error), { status: response.status, code: result.code, evaluation:result.evaluation, duplicate: result.duplicate });
  return result;
}

export function Account({ Dashboard }) {
  const [user, setUser] = useState(null);
  const [page, setPage] = useState("login");
  const [email, setEmail] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  const [enabled, setEnabled] = useState(null);
  const [confirmLink, setConfirmLink] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);

  useEffect(() => {
    const result = new URLSearchParams(location.search).get("google");
    if (result) history.replaceState(null, "", "/");
    if (result === "signed-in") localStorage.setItem("shortlane-account", String(Date.now()));
    if (result === "confirm") setConfirmLink(true);
    if (result === "mismatch") setError(`Choose the Google account with the same email as your ${BRAND.name} account.`);
    if (result === "existing") setError("Sign in with your existing method, then select Link Google.");
    if (result === "invalid") setError("Google sign-in failed or expired. Please try again.");
    if (result === "cancelled") setNotice("Google authorization cancelled.");
    const loadGoogle = () => api("auth/google/config").then(data => setEnabled(data.enabled)).catch(() => {
      setEnabled(false);
      setError("Unable to check Google sign-in availability.");
    });
    if (result === "mfa") { setPage("mfa/verify"); setBusy(false); loadGoogle(); }
    else api("auth/me?bootstrap=1").then(data=>{
      setUser(data);
      if (data.googleEnabled===undefined) loadGoogle();
      else setEnabled(data.googleEnabled);
    }).catch(e => {
      loadGoogle();
      if (e.status !== 401) setError(e.message);
    }).finally(() => setBusy(false));
    function changed(event) {
      if (event.key === "shortlane-account") location.reload();
    }
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);

  const pending = React.useMemo(() => new Map(), [user?.id]);
  const authenticated = React.useCallback(async (path, method = "GET", body, key, signal) => {
    const shared = method === "GET" && !signal;
    if (shared && pending.has(path)) return pending.get(path);
    if (method !== "GET") pending.clear();
    const task = withInvalidation(() => api(path, method, body, true, key, signal), path, method);
    if (shared) pending.set(path,task);
    try {
      const result = await task;
      if (method !== "GET") pending.clear();
      return result;
    } catch (e) {
      if (e.status === 401) {
        setUser(null);
        setError(e.message);
      }
      throw e;
    } finally {
      if (pending.get(path) === task) pending.delete(path);
    }
  },[pending]);

  const request = (method = "GET", id = "", body, key) =>
    authenticated("applications" + (id ? "/" + id : ""), method, body, key);
  const profileRequest = (method = "GET", body) => authenticated("me/profile", method, body);

  const screen = user ? "verify-email" : page;
  const secondFactor = screen === "mfa/verify";
  const verifying = screen === "verify-email";
  const resetting = screen === "reset-password";
  const titles = {
    "mfa/verify": "Verify sign-in", login: "Sign in", register: "Create account", "verify-email": "Verify email",
    "forgot-password": "Send reset code", "reset-password": "Reset password",
  };
  useEffect(() => {
    if (!user?.emailVerified) document.title = pageTitle(titles[screen] || "Sign in");
  }, [screen, user?.emailVerified]);
  useEffect(() => setPasswordVisible(false), [screen]);

  function navigate(next, message = "") {
    setPage(next);
    setError("");
    setNotice(message);
  }

  async function perform(action, data) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api("auth/" + action, "POST", data,
        action === "verify-email" || action === "resend");
      if (result?.mfaRequired) return navigate("mfa/verify");
      if (action === "forgot-password") {
        setEmail(data.email);
        navigate("reset-password", result.message);
      } else if (action === "resend") {
        setNotice(result.message);
      } else {
        setUser(action === "reset-password" ? null : result || null);
        navigate("login", result?.message);
        localStorage.setItem("shortlane-account", String(Date.now()));
      }
    } catch (e) {
      if (e.status === 401 && user) setUser(null);
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function google(action) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await api("auth/google/" + action, "POST", { confirm: action === "confirm" });
      if (data.url) {
        location.assign(data.url);
        return;
      }
      setUser(data);
      setConfirmLink(false);
      setNotice(data.googleLinked ? "Google linked." : "Google unlinked.");
    } catch (e) {
      if (e.status === 401) setUser(null);
      setError(e.message);
    }
    setBusy(false);
  }

  const hint = enabled === false && <p className="muted">Google sign-in is unavailable. Configure the Google client ID, secret and callback URL on the server.</p>;
  const googleControls = (
    <div className="google">
      {notice && <p role="status">{notice}</p>}
      {user?.googleLinked ? <>
        <button disabled={busy || !user.hasPassword} onClick={() => google("unlink")}>Unlink Google</button>
        {!user.hasPassword && <p className="muted">To unlink, sign out and use Forgot password to set a password first.</p>}
      </> : confirmLink ? <>
        <p>Confirm linking Google with the same email as {user?.email}?</p>
        <button className="primary" disabled={busy} onClick={() => google("confirm")}>Confirm link</button>
        <button disabled={busy} onClick={() => setConfirmLink(false)}>Cancel</button>
      </> : <>
        <button disabled={busy || !enabled} onClick={() => google("link")}>Link Google</button>
        {hint}
      </>}
    </div>
  );
  const logout = () => { setConfirmLink(false); perform("logout"); };
  if (user?.emailVerified) return <Dashboard key={user.id} {...{ user, request, profileRequest, authenticated, busy, error, logout, googleControls }} />;
  return (
    <>
      <header><div className="wrap line"><strong><BrandLogo /></strong><span className="muted">{BRAND.projectTitle}</span></div></header>
      <main className="account">
        <article>
          <h1>{titles[screen]}</h1>
          <p className="muted" style={{ fontWeight: 600 }}>{BRAND.tagline}</p>
          <p className="muted">
            {secondFactor ? "Enter your authenticator code or one unused recovery code within five minutes."
              : verifying ? "Enter the code sent to " + user.email + " to access your applications. If you need a code, select Resend code."
              : resetting ? "Enter the latest reset code for " + email + " and choose a new password."
              : screen === "forgot-password" ? "Enter your account email to request a six-digit code."
              : "Track your applications and follow-ups privately."}
          </p>
          {(verifying || resetting) && <p>Codes expire after 10 minutes.</p>}
          <form key={screen} onSubmit={event => {
            event.preventDefault();
            const data = Object.fromEntries(new FormData(event.currentTarget));
            if (resetting) data.email = email;
            perform(screen, data);
          }}>
            <fieldset disabled={busy}>
              {secondFactor ? (
                <label>Authenticator or recovery code<input name="code" required autoComplete="one-time-code" maxLength={24} autoCapitalize="none" /></label>
              ) : verifying || resetting ? (
                <label>Six-digit code
                  <input name="code" required inputMode="numeric" pattern="[0-9]{6}"
                    maxLength={6} autoComplete="one-time-code" />
                </label>
              ) : (
                <label>Email
                  <input required type="email" name="email" autoComplete="username"
                    defaultValue={email} maxLength={254} />
                </label>
              )}
              {!secondFactor && !verifying && screen !== "forgot-password" && (
                <label className="account-password">{resetting ? "New password" : "Password"}
                  <span className="account-password-control">
                    <input required type={passwordVisible ? "text" : "password"} name="password" minLength={8}
                      autoComplete={screen === "login" ? "current-password" : "new-password"} />
                    <button type="button" className="password-toggle" aria-label={passwordVisible ? "Hide password" : "Show password"}
                      aria-pressed={passwordVisible} onClick={() => setPasswordVisible(value => !value)}>
                      {passwordVisible ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
                    </button>
                  </span>
                </label>
              )}
              {(screen === "register" || resetting) && <p className="muted">At least 8 characters, up to 72 bytes.</p>}
              {error && <p role="alert">{error}</p>}
              <p role="status">{notice}</p>
              <button className="primary">{busy ? "Please wait..." : titles[screen]}</button>
              {(screen === "login" || screen === "register") && <>
                <button type="button" disabled={!enabled} onClick={() => google("start")}>
                  Continue with Google
                </button>
                {hint}
              </>}
              {screen === "login" && <>
                <button type="button" onClick={() => navigate("forgot-password")}>Forgot password?</button>
                <button type="button" onClick={() => navigate("register")}>Create a student account</button>
              </>}
              {(verifying || resetting) && (
                <button type="button" onClick={() => verifying ? perform("resend")
                  : perform("forgot-password", { email })}>Resend code</button>
              )}
              {verifying ? <button type="button" onClick={logout}>Sign out</button>
                : screen !== "login" && <button type="button" onClick={() => navigate("login")}>Back to sign in</button>}
            </fieldset>
          </form>
        </article>
      </main>
    </>
  );
}
