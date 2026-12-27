import { Check, X, Mail, Trash2, RefreshCw } from "lucide-react";
import React, { useCallback, useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";

import { closedReasons, limits, stages } from "../fields.js";

const CALLBACK_MESSAGES = new Map(Object.entries({
  connected: "Select labels or a search query before scanning.",
  invalid: "Gmail consent failed or expired. Please try again.",
  cancelled: "Gmail authorization cancelled.",
}));

function ReviewCard({ request, viewApplication, item, applications, onSave, onConfirm, onReject, busy }) {
  const [message, setMessage] = useState(null);
  const [opening, setOpening] = useState(false);
  async function openMail() {
    setOpening(true);
    try { setMessage(await request("email-updates/" + item.id + "/message")); }
    catch (e) { setMessage({error:e.message}); }
    finally { setOpening(false); }
  }
  const [company, setCompany] = useState(item.extracted?.company || "");
  const [role, setRole] = useState(item.extracted?.role || "");
  const [stage, setStage] = useState(item.extracted?.stage || "Applied");
  const [closedReason, setClosedReason] = useState(item.extracted?.closedReason || "");
  const [requisitionId, setRequisitionId] = useState(item.extracted?.requisitionId || "");
  const [schedule, setSchedule] = useState(false);
  const [deadline, setDeadline] = useState(item.extracted?.deadline || "");
  const [interviewDate, setInterviewDate] = useState(item.extracted?.interviewDate || "");
  const [interviewTime, setInterviewTime] = useState(item.extracted?.interviewTime || "");
  const [targetAppId, setTargetAppId] = useState(item.suggestedApplicationId || "");

  useEffect(() => {
    setCompany(item.extracted?.company || "");
    setRole(item.extracted?.role || "");
    setStage(item.extracted?.stage || "Applied");
    setClosedReason(item.extracted?.closedReason || "");
    setRequisitionId(item.extracted?.requisitionId || "");
    setInterviewDate(item.extracted?.interviewDate || "");
    setInterviewTime(item.extracted?.interviewTime || "");
    setTargetAppId(item.suggestedApplicationId || "");
  }, [item.id, item.updatedAt]);

  const proposed = {
    company,
    role,
    stage,
    closedReason: stage === "Closed" ? closedReason : "",
    requisitionId,
    interviewDate,
    interviewTime, deadline,
  };

  const selectedApp = applications.find((a) => a.id === targetAppId) || null;
  const candidateIds = new Set((item.matchCandidates || []).map((c) => c.applicationId));
  const otherApps = applications.filter((a) => !candidateIds.has(a.id));

  const matchBadge =
    item.matchStatus === "matched"
      ? "Matched"
      : item.matchStatus === "ambiguous"
        ? "Ambiguous match — choose"
        : "No match";

  return (
    <li className={"email-review-card state-" + item.state}>
      <details>
      <summary>
        <strong>{item.extracted?.company || item.mailMeta?.fromDomain || "Unknown company"}</strong>
        {" / "}{item.mailMeta?.category || "Recruitment update"}{" / "}
        {(message?.unread ?? item.mailMeta?.unread) == null ? "Read status unknown" :
          (message?.unread ?? item.mailMeta.unread) ? "Unread in Gmail" : "Read in Gmail"}
      <div className="email-review-head line">
        <div className="email-review-meta">
          <span className={"email-match-badge " + item.matchStatus}>{matchBadge}</span>
          <span className="notif-cat">{item.extracted?.confidence || "low"} confidence</span>
          {item.mailMeta?.fromDomain && <span className="muted">from {item.mailMeta.sender || item.mailMeta.fromDomain}</span>}
          {item.mailMeta?.receivedAt && (
            <time className="muted" dateTime={item.mailMeta.receivedAt}>
              {new Date(item.mailMeta.receivedAt).toLocaleString()}
            </time>
          )}
        </div>
        <span className="muted">{item.state}</span>
      </div>

      {item.mailMeta?.subjectPreview && (
        <p className="email-subject"><strong>{item.mailMeta.subjectPreview}</strong></p>
      )}
      {item.mailMeta?.snippet && <p className="email-snippet muted">{item.mailMeta.snippet}</p>}

      </summary>
      <div className="notif-actions-row">
        <button disabled={opening} onClick={openMail}>{opening ? "Opening..." : "View Email"}</button>
        {(item.appliedApplicationId || selectedApp) && <button onClick={() => viewApplication(item.appliedApplicationId || selectedApp.id)}>View Application</button>}
      </div>
      {message?.error ? <p role="alert">{message.error}</p> : message && <div className="gmail-preview">
        <strong>{message.subject}</strong><p>{message.sender}</p><p>{message.text || "No text preview available."}</p>
        <span>Read-only Gmail preview (up to 4,000 characters)</span>
      </div>}
      {item.state === "pending" ? (
        <>
          <div className="profile-grid email-edit-grid">
            <label>
              Company
              <input
                maxLength={limits.company}
                value={company}
                onChange={(e) => setCompany(e.target.value)}
              />
            </label>
            <label>
              Job role
              <input
                maxLength={limits.role}
                value={role}
                onChange={(e) => setRole(e.target.value)}
              />
            </label>
            <label>
              Proposed stage
              <select value={stage} onChange={(e) => setStage(e.target.value)}>
                {stages.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            {stage === "Closed" && (
              <label>
                Closed reason
                <select value={closedReason} onChange={(e) => setClosedReason(e.target.value)}>
                  <option value="">Not specified</option>
                  {closedReasons.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
            )}
            <label>
              Requisition ID
              <input
                maxLength={limits.requisitionId}
                value={requisitionId}
                onChange={(e) => setRequisitionId(e.target.value)}
              />
            </label>
            <label>
              Registration deadline
              <input type="date" value={deadline} onChange={e=>setDeadline(e.target.value)} />
            </label>
            <label>
              Interview date
              <input
                type="date"
                value={interviewDate}
                onChange={(e) => setInterviewDate(e.target.value)}
              />
            </label>
            <label>
              Interview time
              <input
                type="time"
                value={interviewTime}
                onChange={(e) => setInterviewTime(e.target.value)}
              />
            </label>
            <label>
              {stage === "Interview" && <span><input type="checkbox" checked={schedule} onChange={e=>setSchedule(e.target.checked)} />
                Add a 60-minute interview to my calendar in my profile time zone (browser zone if unset)</span>}
              Target application
              <select value={targetAppId} onChange={(e) => setTargetAppId(e.target.value)}>
                <option value="">Create new application</option>
                {item.matchCandidates?.length > 0 && (
                  <optgroup label="Suggested matches">
                    {item.matchCandidates.map((c) => (
                      <option key={c.applicationId} value={c.applicationId}>
                        {c.company} — {c.role} ({c.stage}) [{c.reasons.join(", ")}]
                      </option>
                    ))}
                  </optgroup>
                )}
                {otherApps.length > 0 && (
                  <optgroup label="Other applications">
                    {otherApps.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.company} — {a.role} ({a.stage})
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
          </div>

          <div className="notif-actions-row">
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() =>
                onConfirm(item, {
                  action: selectedApp ? "update" : "create",
                  applicationId: selectedApp?.id,
                  version: selectedApp?.version,
                  proposed, schedule: stage === "Interview" && schedule, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                })
              }
            >
              <Check size={15} aria-hidden="true" />
              {selectedApp ? "Confirm & update timeline" : "Add to Tracker"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onSave(item.id, { ...proposed, suggestedApplicationId: targetAppId || null })}
            >
              Save draft edits
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => onReject(item.id)}
            >
              <X size={15} aria-hidden="true" /> Reject
            </button>
          </div>
        </>
      ) : (
        <p className="muted">
          {item.extracted?.company || "Unknown company"} &middot; {item.extracted?.role || "Unknown role"} &middot; {item.extracted?.stage}
          {item.reviewedAt && ` · Reviewed ${new Date(item.reviewedAt).toLocaleString()}`}
        </p>
      )}
      </details>
    </li>
  );
}

export default function EmailUpdates({ request, close, onApplied, viewApplication }) {
  const [data, setData] = useState(null);
  const [labels, setLabels] = useState([]);
  const [selectedLabels, setSelectedLabels] = useState([]);
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState("pending");
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(
    () => CALLBACK_MESSAGES.get(new URLSearchParams(location.search).get("emailUpdates")) || "",
  );

  useEffect(() => {
    function restore(event) {
      if (event.persisted) { setConnecting(false); setBusy(false); }
    }
    window.addEventListener("pageshow",restore);
    return () => window.removeEventListener("pageshow",restore);
  },[]);

  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.has("emailUpdates")) {
      url.searchParams.delete("emailUpdates");
      url.hash = "view=emailUpdates";
      history.replaceState(null, "", url);
    }
  }, []);

  const load = useCallback(async (nextState = stateFilter) => {
    setError("");
    setLoading(true);
    try {
      const result = await request("email-updates?state=" + nextState);
      setData(result);
      setSelectedLabels(result.filters?.labels || []);
      setQuery(result.filters?.query || "");
      if (result.connected && !result.expired) {
        try {
          const labelRes = await request("email-updates/labels");
          setLabels(labelRes.labels || []);
        } catch (e) {
          setLabels([]);
          if (e.status === 409) setData(prev => ({ ...prev, expired:true }));
          setError(e.message);
        }
      } else {
        setLabels([]);
      }
    } catch (e) {
      setError(e.message || "Unable to load email updates.");
    } finally {
      setLoading(false);
    }
  }, [request, stateFilter]);

  useEffect(() => { load(stateFilter); }, [stateFilter, load]);

  async function connect() {
    if (!data.enabled) return setError(data.configurationError || "Gmail is not configured for this address.");
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setConnecting(true);
      const res = await request("email-updates/connect", "POST");
      if (new URL(res.url).origin !== "https://accounts.google.com") throw Error("Invalid Google authorization address.");
      location.assign(res.url);
    } catch (e) {
      setConnecting(false);
      setError(e.message);
      setBusy(false);
    }
  }

  async function saveFilters(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("email-updates/filters", "PUT", { labels: selectedLabels, query });
      setNotice("Scan filters saved.");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function scanNow() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("email-updates/filters", "PUT", { labels: selectedLabels, query });
      const res = await request("email-updates/scan", "POST");
      setNotice(`Scanned ${res.scanned} message(s). ${res.created} new for review, ${res.duplicates} duplicate(s) skipped.` + (res.failures ? ` Could not retrieve ${res.failures} message(s). Try syncing again.` : ""));
      await load(stateFilter);
    } catch (e) {
      await load(stateFilter);
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect(purge = false) {
    if (purge && !confirm("Disconnect Gmail and permanently remove retained email updates? Tracker applications are preserved.")) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await request("email-updates/disconnect", "POST", { purge });
      setNotice(
        res.revoked === false ? "Disconnected locally. Revoke remaining access in Google Account > Security > Third-party connections." : purge
          ? `Gmail disconnected and ${res.purged} retained update(s) purged.`
          : "Gmail disconnected. Stored credentials were removed.",
      );
      await load(stateFilter);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function purgeRetained() {
    if (!confirm("Permanently remove retained email updates? Tracker applications are preserved.")) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await request("email-updates/purge", "DELETE");
      setNotice(`Purged ${res.purged} retained email update record(s). Existing applications were preserved.`);
      await load(stateFilter);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveDraft(id, patch) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("email-updates/" + id, "PATCH", patch);
      setNotice("Draft edits saved.");
      await load(stateFilter);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmItem(item, payload) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("email-updates/" + item.id + "/confirm", "POST", payload);
      setNotice("Update confirmed and applied via the application timeline.");
      onApplied?.();
      await load(stateFilter);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function rejectItem(id) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("email-updates/" + id + "/reject", "POST");
      setNotice("Proposed update rejected. Mail snippet cleared.");
      await load(stateFilter);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  function toggleLabel(id) {
    setSelectedLabels((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="notif-conn"><Mail size={15} aria-hidden="true" /> Read-only Gmail</span>
        </div>
      </header>
      <main className="wrap settings email-updates-page">
        <div className="line settings-title">
          <div>
            <h1>Email application updates</h1>
            <p className="muted">
              Optional read-only Gmail review queue. Nothing updates your applications or Due now list until you confirm.
            </p>
          </div>
        </div>

        {notice && <p role="status">{notice}</p>}
        {error && (
          <p role="alert">
            {error}{" "}
            <button type="button" onClick={() => load(stateFilter)}>Retry</button>
          </p>
        )}

        {loading && !data ? (
          <p role="status">Loading email updates...</p>
        ) : data && (
          <>
            <article className="profile-section">
              <h2>Gmail connection</h2>
              <p className="muted">
                Requests only <code>gmail.readonly</code> consent. Only user-selected labels or search queries are scanned. Full email bodies and attachments are never stored.
              </p>
              {!data.enabled && (
                <p className="muted">
                  Gmail import is unavailable. Configure <code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code>, <code>GOOGLE_GMAIL_REDIRECT_URI</code>, and <code>GMAIL_ENCRYPTION_KEY</code> on the server.
                </p>
              )}
              {data.connected && !data.expired && <p className="gmail-connected">Connected {data.address && "as " + data.address}</p>}
              {data.expired && (
                <p role="alert">Gmail consent expired or was revoked. Reconnect to resume scanning.</p>
              )}
              <div className="sync-actions">
                {(!data.connected || data.expired) && (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={connect}
                  >
                    {connecting ? "Opening Google..." : data.connected ? "Reconnect Gmail" : "Connect Gmail (read-only)"}
                  </button>
                )}
                {data.connected && (
                  <>
                    <button type="button" disabled={busy} onClick={() => disconnect(false)}>
                      Disconnect Gmail
                    </button>
                    <button type="button" className="danger" disabled={busy} onClick={() => disconnect(true)}>
                      Disconnect &amp; purge data
                    </button>
                  </>
                )}
                {(data.counts.pending + data.counts.applied + data.counts.rejected > 0) && (
                  <button type="button" className="danger" disabled={busy} onClick={purgeRetained}>
                    <Trash2 size={15} aria-hidden="true" /> Purge retained mail data
                  </button>
                )}
              </div>
              {data.lastScanAt && (
                <p className="muted">
                  Last synchronized: {new Date(data.lastScanAt).toLocaleString()} ({data.lastScanCount} new item(s)).
                </p>
              )}
            </article>

            {data.connected && !data.expired && (
              <article className="profile-section">
                <h2>Scan filters</h2>
                <form onSubmit={saveFilters}>
                  <p className="muted">Choose at least one Gmail label or a search query to limit processing.</p>
                  {labels.length > 0 && (
                    <fieldset className="checks">
                      <legend>Labels</legend>
                      {labels.map((label) => (
                        <label key={label.id}>
                          <input
                            type="checkbox"
                            checked={selectedLabels.includes(label.id)}
                            onChange={() => toggleLabel(label.id)}
                          />
                          {label.name}
                        </label>
                      ))}
                    </fieldset>
                  )}
                  <label>
                    Gmail search query
                    <input
                      maxLength={200}
                      placeholder="e.g. subject:interview OR from:careers.example.com"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </label>
                  <div className="notif-actions-row">
                    <button type="submit" disabled={busy}>Save filters</button>
                    <button type="button" className="primary" disabled={busy} onClick={scanNow}>
                      <RefreshCw size={15} aria-hidden="true" /> {busy ? "Please wait..." : "Sync Now"}
                    </button>
                  </div>
                </form>
              </article>
            )}

            <article className="profile-section">
              <div className="notif-toolbar line">
                <h2>Review queue</h2>
                <div className="view-switch" role="tablist" aria-label="Review queue filter">
                  {[
                    ["pending", `Pending (${data.counts.pending})`],
                    ["applied", `Applied (${data.counts.applied})`],
                    ["rejected", `Rejected (${data.counts.rejected})`],
                    ["all", "All"],
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={stateFilter === key}
                      aria-pressed={stateFilter === key}
                      onClick={() => setStateFilter(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {data.items.length === 0 ? (
                <p className="muted notif-empty">
                  {stateFilter === "pending"
                    ? "No pending email updates to review."
                    : "No items in this view."}
                </p>
              ) : (
                <ul className="email-review-list">
                  {data.items.map((item) => (
                    <ReviewCard
                      key={item.id}
                      request={request} viewApplication={viewApplication}
                      item={item}
                      applications={data.applications}
                      onSave={saveDraft}
                      onConfirm={confirmItem}
                      onReject={rejectItem}
                      busy={busy}
                    />
                  ))}
                </ul>
              )}
            </article>
          </>
        )}
      </main>
    </>
  );
}
