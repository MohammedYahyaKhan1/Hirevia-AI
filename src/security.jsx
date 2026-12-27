import React, { useEffect, useRef, useState } from "react";

export function Security({ request, close, logout }) {
  const [data, setData] = useState(null);
  const [setup, setSetup] = useState(null);
  const [codes, setCodes] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirmDisable, setConfirmDisable] = useState(false);
  const confirmDialog = useRef(null);
  const base = "me/security";

  async function run(action = "", body) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (action) {
        const revoke = action.startsWith("/sessions/");
        const result = await request(base + action, revoke ? "DELETE" : "POST", body);
        if (action === "/mfa/setup") return setSetup(result);
        if (revoke) setMessage("Sessions updated.");
        else {
          setSetup(null);
          setCodes(result.recoveryCodes || null);
          setMessage(result.enabled ? "Two-factor authentication enabled." : "Two-factor authentication disabled.");
        }
      }
      setData(await request(base));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { run(); }, []);
  useEffect(() => {
    const dialog = confirmDialog.current;
    if (!dialog) return;
    if (confirmDisable && !dialog.open) dialog.showModal();
    else if (!confirmDisable && dialog.open) dialog.close();
  }, [confirmDisable]);
  return (
    <>
      <main className="wrap settings security">
        <div className="line settings-title">
          <h1>Security</h1>
        </div>
        <p role="status">{busy ? "Please wait..." : message}</p>
        {error && <div role="alert">{error}<button onClick={() => run()}>Refresh security details</button></div>}
        {codes && <article className="profile-section">
          <h2>Save your recovery codes</h2>
          <p>These are shown once. Store them privately away from your phone. Each code works once.</p>
          <ul>{codes.map(code => <li key={code}><code>{code}</code></li>)}</ul>
          <button className="primary" onClick={() => setCodes(null)}>I saved my codes</button>
        </article>}
        {data && <>
          <article className="profile-section">
            <h2>Two-factor authentication</h2>
            {data.enabled ? <>
              <p>On - {data.remaining} recovery codes left</p>
              <p>Lost your phone? Sign in using a recovery code and disable within five minutes. Set up your replacement immediately.</p>
              <button className="danger" disabled={busy} onClick={() => setConfirmDisable(true)}>Disable two-factor authentication</button>
            </> : setup ? (
              <form onSubmit={e => {
                e.preventDefault();
                run("/mfa/confirm", { code: e.currentTarget.elements.code.value });
              }}>
                <p>Scan this QR code in your authenticator app or enter the setup key manually. Confirm within ten minutes.</p>
                <img width="256" src={setup.qr} alt="Authenticator setup QR code" />
                <p>Setup key <code>{setup.secret}</code></p>
                <fieldset disabled={busy}>
                  <label>Six-digit code<input name="code" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} /></label>
                  <button className="primary">Confirm and enable</button>
                  <button type="button" onClick={() => setSetup(null)}>Cancel</button>
                </fieldset>
              </form>
            ) : <>
              <p>Off - Add a second step to password and Google sign-in.</p>
              {!data.configured && <p>Authenticator setup requires the server MFA encryption key.</p>}
              <button className="primary" disabled={busy || !data.configured} onClick={() => run("/mfa/setup")}>Set up authenticator</button>
            </>}
            <p className="muted">Enabling or disabling signs out all other sessions.</p>
          </article>
          <article className="profile-section">
            <h2>Active sessions</h2>
            {data.sessions.length < 2 && <p className="muted">No other active sessions.</p>}
            {data.sessions.map(s => (
              <div className="line session" key={s.id}>
                <div><strong>{s.device}{s.current && " (this session)"}</strong>
                  <p className="muted">Last active {s.lastActive ? new Date(s.lastActive).toLocaleString() : "unknown"}</p>
                </div>
                <button disabled={busy} onClick={() => s.current ? logout() : run("/sessions/" + s.id)}>
                  {s.current ? "Sign out" : "Revoke"}
                </button>
              </div>
            ))}
            <button className="danger" disabled={busy || data.sessions.length < 2}
              onClick={() => run("/sessions/others")}>Revoke all other sessions</button>
          </article>
        </>}
      </main>
      <dialog className="security-confirm-dialog" ref={confirmDialog} aria-labelledby="security-confirm-title"
        onCancel={event => { event.preventDefault(); setConfirmDisable(false); }}>
        <h2 id="security-confirm-title">Disable two-factor authentication?</h2>
        <p>This will invalidate all recovery codes and sign out your other active sessions.</p>
        <div className="security-confirm-actions">
          <button type="button" disabled={busy} onClick={() => setConfirmDisable(false)}>Keep enabled</button>
          <button type="button" className="danger" disabled={busy} onClick={() => {
            setConfirmDisable(false);
            run("/mfa/disable");
          }}>Disable 2FA</button>
        </div>
      </dialog>
    </>
  );
}