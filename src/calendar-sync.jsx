import React, { useEffect, useState } from "react";

const messages = new Map(Object.entries({
  connected: "Google Calendar connected.",
  invalid: "Calendar consent failed or expired. Please try again.",
  mismatch: "Use the same Google account as before and a current Hirevia AI session.",
  cancelled: "Calendar consent cancelled.",
}));

export function CalendarSync({ request, items, zone }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, reload] = useState(0);
  const [notice, setNotice] = useState(() => messages.get(new URLSearchParams(location.search).get("calendar")) || "");

  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.has("calendar")) {
      url.searchParams.delete("calendar");
      history.replaceState(null, "", url);
    }
  }, []);

  useEffect(() => {
    let active = true, timer;
    async function check() {
      try {
        const data = await request("calendar");
        if (!active) return;
        setStatus(data);
        if (data.enabled && !data.expired && data.jobs.some(j => j.state === "pending"))
          timer = setTimeout(check, 4000);
      } catch (e) {
        if (active) setError(e.message);
      }
    }
    check();
    return () => { active = false; clearTimeout(timer); };
  }, [items, revision]);

  async function action(name) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await request("calendar/" + name, "POST");
      if (name === "connect") return location.assign(result.url);
      setNotice(name === "retry" ? "Failed jobs queued again." : "Disconnected. Existing Google events were kept.");
      reload(n => n + 1);
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  const counts = state => status.jobs.filter(job => job.state === state).length;
  return <article className="profile-section calendar-sync">
    <h2>Google Calendar</h2>
    <p className="muted">One-way sync sends existing and new rounds, company names, times and meeting links to your primary Google calendar. Notes and outcomes stay here. Google edits do not update Hirevia AI.</p>
    <p className="muted">Disconnecting stops future updates and leaves existing Google events in place. Reconnecting the same account applies changes and cancellations made while offline.</p>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error} <button onClick={() => { setError(""); reload(n => n+1); }}>Refresh sync status</button></p>}
    {!status ? !error && <p role="status">Checking connection...</p> : <>
      {!status.enabled && <p>Calendar sync is unavailable. Ask the administrator to configure Calendar OAuth and encryption.</p>}
      {status.expired && <p role="alert">Google authorization expired. Reconnect to resume sync.</p>}
      <div className="sync-actions">
        {(!status.connected || status.expired) && <button className="primary" disabled={busy || !status.enabled}
          onClick={() => action("connect")}>{status.connected ? "Reconnect Google Calendar" : "Connect Google Calendar"}</button>}
        {status.connected && <>
          <span role="status">Pending {counts("pending")} &middot; Synced {counts("synced")} &middot; Failed {counts("failed")}</span>
          {counts("failed") > 0 && !status.expired && <button disabled={busy || !status.enabled} onClick={() => action("retry")}>Retry failed syncs</button>}
          <button disabled={busy} className="danger" onClick={() => action("disconnect")}>Disconnect Google Calendar</button>
        </>}
        {busy && <span role="status">Working...</span>}
      </div>
      {status.connected && (status.jobs.length ? <details>
        <summary>Sync details</summary>
        <ul>{status.jobs.map(job => <li key={job.id}>{job.round} &middot; {new Date(job.start).toLocaleString(undefined, { timeZone: zone })}
          {job.status === "Cancelled" && " (cancellation)"} &mdash; <b>{job.state}</b></li>)}</ul>
      </details> : <p>No interviews to sync yet.</p>)}
    </>}
  </article>;
}
