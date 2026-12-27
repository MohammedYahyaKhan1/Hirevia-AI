import { Puzzle, KeyRound, Copy, Trash2 } from "lucide-react";
import React, { useCallback, useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";


export default function ExtensionSettings({ request, close }) {
  const [tokens, setTokens] = useState([]);
  const [label, setLabel] = useState("My Browser");
  const [expiresInDays, setExpiresInDays] = useState(30);
  const [newToken, setNewToken] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const data = await request("extension/tokens");
      setTokens(data.items || []);
    } catch (e) {
      setError(e.message || "Unable to load extension tokens.");
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => { load(); }, [load]);

  async function createToken(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setNewToken("");
    setBusy(true);
    try {
      const res = await request("extension/tokens", "POST", {
        label,
        expiresInDays: Number(expiresInDays),
      });
      setNewToken(res.token);
      setNotice("Token created. Copy it now — it will not be shown again.");
      await load();
    } catch (e) {
      setError(e.message || "Could not create token.");
    } finally {
      setBusy(false);
    }
  }

  async function revokeToken(id) {
    setError("");
    setNotice("");
    try {
      await request("extension/tokens/" + id, "DELETE");
      setNotice("Token revoked immediately.");
      await load();
    } catch (e) {
      setError(e.message || "Could not revoke token.");
    }
  }

  async function copyToken() {
    try {
      await navigator.clipboard.writeText(newToken);
      setNotice("Token copied to clipboard.");
    } catch {
      setError("Select and copy the token manually.");
    }
  }

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="notif-conn"><Puzzle size={15} aria-hidden="true" /> Browser Extension</span>
        </div>
      </header>
      <main className="wrap settings">
        <div className="line settings-title">
          <div>
            <h1>Browser extension</h1>
            <p className="muted">
              Create limited, revocable tokens scoped strictly to saving jobs (`jobs:save`). No session cookies are shared and no browsing history is collected.
            </p>
          </div>
        </div>

        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}

        <article className="profile-section">
          <h2>Create extension token</h2>
          <form onSubmit={createToken}>
            <div className="profile-grid">
              <label>Label *<input required maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} /></label>
              <label>Expires in (days, 1–90)<input type="number" min="1" max="90" value={expiresInDays} onChange={(e) => setExpiresInDays(e.target.value)} /></label>
            </div>
            <button type="submit" className="primary" disabled={busy}>
              <KeyRound size={15} aria-hidden="true" /> Create token
            </button>
          </form>

          {newToken && (
            <div className="analyzer-warning" style={{ marginTop: "12px" }}>
              <strong>Save this token now (shown once):</strong>
              <div className="notif-actions-row" style={{ marginTop: "6px" }}>
                <code>{newToken}</code>
                <button type="button" onClick={copyToken}><Copy size={14} aria-hidden="true" /> Copy</button>
              </div>
            </div>
          )}
        </article>

        <article className="profile-section">
          <h2>Active &amp; revoked tokens</h2>
          {loading ? (
            <p role="status">Loading tokens...</p>
          ) : tokens.length === 0 ? (
            <p className="muted">No extension tokens yet.</p>
          ) : (
            <ul className="doc-list">
              {tokens.map((t) => (
                <li key={t.id} className="doc-item line">
                  <div>
                    <div className="doc-meta">
                      <strong>{t.label}</strong>
                      <span className={t.revokedAt ? "pill-miss" : "pill-match"}>
                        {t.revokedAt ? "Revoked" : "Active"}
                      </span>
                      <span className="notif-cat">{t.scopes.join(", ")}</span>
                    </div>
                    <span className="muted">
                      Expires {new Date(t.expiresAt).toLocaleDateString()}
                      {t.lastUsedAt && ` · Last used ${new Date(t.lastUsedAt).toLocaleString()}`}
                    </span>
                  </div>
                  {!t.revokedAt && (
                    <button type="button" className="danger" onClick={() => revokeToken(t.id)}>
                      <Trash2 size={14} aria-hidden="true" /> Revoke
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </article>

        <article className="profile-section">
          <h2>Install locally (Chrome / Edge)</h2>
          <ol>
            <li>Open <code>chrome://extensions</code> or <code>edge://extensions</code> and enable <strong>Developer mode</strong>.</li>
            <li>Click <strong>Load unpacked</strong> and choose the <code>shortlane/extension</code> folder.</li>
            <li>Open the popup, expand <strong>Connection settings</strong>, enter your Hirevia AI origin, and paste your token.</li>
          </ol>
        </article>
      </main>
    </>
  );
}
