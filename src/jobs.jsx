import { ExternalLink, Trash2, Briefcase, RefreshCw, BookmarkCheck, Bookmark } from "lucide-react";
import React, { useCallback, useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";


function formatSalary(salary) {
  if (!salary) return "Not disclosed";
  const fmt = new Intl.NumberFormat("en-IN");
  return `INR ${fmt.format(salary.min)} – ${fmt.format(salary.max)}/yr`;
}

function SavedJobCard({ item, onSaveNotes, onRemove, onTrack, busy }) {
  const [notes, setNotes] = useState(item.notes || "");
  const [confirmTrack, setConfirmTrack] = useState(false);

  useEffect(() => { setNotes(item.notes || ""); }, [item.id, item.notes]);

  return (
    <li className="job-card">
      <div className="line job-card-head">
        <div>
          <div className="doc-meta">
            <span className="notif-cat">{item.workMode}</span>
            {item.expired && <span className="pill-miss">Expired — reference preserved</span>}
            {item.listingRemoved && <span className="pill-miss">Listing removed — snapshot kept</span>}
            {item.trackedApplicationId && <span className="pill-match">Tracked as application</span>}
          </div>
          <h3>{item.company} — {item.role}</h3>
          <span className="muted">
            {item.location || "Location unspecified"} &middot; {formatSalary(item.salary)}
            {item.expiresAt && ` · Expires ${new Date(item.expiresAt).toLocaleDateString()}`}
          </span>
        </div>
        <div className="notif-item-actions">
          {item.sourceUrl && (
            <a className="job-ext-link" href={item.sourceUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={14} aria-hidden="true" /> Open original
            </a>
          )}
          <button type="button" className="danger" disabled={busy} onClick={() => onRemove(item.id)}>
            <Trash2 size={14} aria-hidden="true" /> Remove
          </button>
        </div>
      </div>

      {item.eligibility && <p className="muted">Eligibility: {item.eligibility}</p>}
      {item.skillLabels?.length > 0 && (
        <ul className="analyzer-pills">
          {item.skillLabels.map((s) => <li key={s} className="pill-verified">{s}</li>)}
        </ul>
      )}

      <label className="skill-adhoc-label">
        Private notes
        <textarea rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      <div className="notif-actions-row">
        <button type="button" disabled={busy} onClick={() => onSaveNotes(item.id, notes)}>
          Save notes
        </button>
        {!item.trackedApplicationId && (
          confirmTrack ? (
            <>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => { setConfirmTrack(false); onTrack(item.listingId); }}
              >
                I applied externally - add to tracker
              </button>
              <button type="button" disabled={busy} onClick={() => setConfirmTrack(false)}>Cancel</button>
            </>
          ) : (
            <button type="button" className="primary" disabled={busy} onClick={() => setConfirmTrack(true)}>
              Track application
            </button>
          )
        )}
      </div>
    </li>
  );
}

export default function Jobs({ request, close, onTracked }) {
  const [tab, setTab] = useState("catalogue");
  const [catalogue, setCatalogue] = useState(null);
  const [saved, setSaved] = useState([]);
  const [q, setQ] = useState("");
  const [workMode, setWorkMode] = useState("");
  const [skill, setSkill] = useState("");
  const [location, setLocation] = useState("");
  const [includeExpired, setIncludeExpired] = useState(false);
  const [confirmId, setConfirmId] = useState(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadAll = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set("q", q.trim());
      if (workMode) params.set("workMode", workMode);
      if (skill.trim()) params.set("skill", skill.trim());
      if (location.trim()) params.set("location", location.trim());
      if (includeExpired) params.set("includeExpired", "1");
      const [catRes, savedRes] = await Promise.all([
        request("jobs" + (params.toString() ? "?" + params : "")),
        request("jobs/saved"),
      ]);
      setCatalogue(catRes);
      setSaved(savedRes.items || []);
    } catch (e) {
      setError(e.message || "Unable to load jobs.");
    } finally {
      setLoading(false);
    }
  }, [request, q, workMode, skill, location, includeExpired]);

  useEffect(() => {
    const timer = setTimeout(loadAll, 200);
    return () => clearTimeout(timer);
  }, [loadAll]);

  async function importFeed() {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const res = await request("jobs/import", "POST");
      setNotice(`Imported ${res.imported} new listing(s), updated ${res.updated}, catalog total ${res.totalCatalog}.`);
      await loadAll();
    } catch (e) {
      setError(e.message || "Feed import failed.");
    } finally {
      setBusy(false);
    }
  }

  async function saveBookmark(listingId) {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await request(`jobs/${listingId}/save`, "POST", {});
      setNotice("Job bookmarked.");
      await loadAll();
    } catch (e) {
      setError(e.message || "Could not bookmark job.");
    } finally {
      setBusy(false);
    }
  }

  async function saveNotes(savedId, notes) {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await request(`jobs/saved/${savedId}`, "PATCH", { notes });
      setNotice("Notes saved.");
      await loadAll();
    } catch (e) {
      setError(e.message || "Could not save notes.");
    } finally {
      setBusy(false);
    }
  }

  async function removeSaved(savedId) {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await request(`jobs/saved/${savedId}`, "DELETE");
      setNotice("Bookmark removed.");
      await loadAll();
    } catch (e) {
      setError(e.message || "Could not remove bookmark.");
    } finally {
      setBusy(false);
    }
  }

  async function trackJob(listingId) {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const res = await request(`jobs/${listingId}/track`, "POST", { confirm: true });
      setConfirmId(null);
      setNotice(res.duplicate ? "This job is already tracked as an application." : "Application created and added to your tracker.");
      onTracked?.();
      await loadAll();
    } catch (e) {
      setError(e.message || "Could not track application.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="notif-conn"><Briefcase size={15} aria-hidden="true" /> Jobs Catalogue</span>
        </div>
      </header>
      <main className="wrap settings jobs-page">
        <div className="line settings-title">
          <div>
            <h1>Job listings &amp; saved jobs</h1>
            <p className="muted">
              Browse normalized campus listings, keep private bookmarks (even after expiry), and convert confirmed jobs into tracked applications.
            </p>
          </div>
        </div>

        {notice && <p role="status">{notice}</p>}
        {error && (
          <p role="alert">
            {error} <button type="button" onClick={loadAll}>Retry</button>
          </p>
        )}

        <div className="notif-toolbar line">
          <div className="view-switch" role="tablist" aria-label="Jobs sections">
            <button type="button" role="tab" aria-selected={tab === "catalogue"} aria-pressed={tab === "catalogue"} onClick={() => setTab("catalogue")}>
              Catalogue ({catalogue?.total ?? 0})
            </button>
            <button type="button" role="tab" aria-selected={tab === "saved"} aria-pressed={tab === "saved"} onClick={() => setTab("saved")}>
              Saved jobs ({saved.length})
            </button>
          </div>
          <button type="button" disabled={busy} onClick={importFeed}>
            <RefreshCw size={15} aria-hidden="true" />
            {catalogue?.feed?.name === "authorized-feed" ? "Import feed" : "Load sample listings"}
          </button>
        </div>

        {tab === "catalogue" ? (
          <article className="profile-section">
            <div className="profile-grid jobs-filters">
              <label>
                Search
                <input placeholder="Company, role, location, skill" value={q} onChange={(e) => setQ(e.target.value)} />
              </label>
              <label>
                Work mode
                <select value={workMode} onChange={(e) => setWorkMode(e.target.value)}>
                  <option value="">Any mode</option>
                  <option value="remote">Remote</option>
                  <option value="hybrid">Hybrid</option>
                  <option value="onsite">On-site</option>
                </select>
              </label>
              <label>
                Skill
                <input placeholder="e.g. React, Java" value={skill} onChange={(e) => setSkill(e.target.value)} />
              </label>
              <label>
                Location
                <input placeholder="e.g. Bengaluru" value={location} onChange={(e) => setLocation(e.target.value)} />
              </label>
            </div>
            <label className="letter-consent-check">
              <input type="checkbox" checked={includeExpired} onChange={(e) => setIncludeExpired(e.target.checked)} />
              Include expired listings
            </label>

            {loading && !catalogue ? (
              <p role="status">Loading job listings...</p>
            ) : !catalogue?.items?.length ? (
              <p className="muted notif-empty">No matching listings found. Click &ldquo;Load sample listings&rdquo; to import fictional campus fixtures.</p>
            ) : (
              <ul className="jobs-list">
                {catalogue.items.map((job) => (
                  <li key={job.id} className="job-card">
                    <div className="line job-card-head">
                      <div>
                        <div className="doc-meta">
                          <span className="notif-cat">{job.workMode}</span>
                          {job.expired && <span className="pill-miss">Expired</span>}
                          {job.saved?.trackedApplicationId && <span className="pill-match">Tracked</span>}
                        </div>
                        <h3>{job.company} — {job.role}</h3>
                        <span className="muted">
                          {job.location || "Location unspecified"} &middot; {formatSalary(job.salary)}
                          {job.expiresAt && ` · Expires ${new Date(job.expiresAt).toLocaleDateString()}`}
                        </span>
                      </div>
                      <div className="notif-item-actions">
                        {job.sourceUrl && (
                          <a className="job-ext-link" href={job.sourceUrl} target="_blank" rel="noopener noreferrer">
                            <ExternalLink size={14} aria-hidden="true" /> Open original
                          </a>
                        )}
                        {job.saved ? (
                          <button type="button" onClick={() => setTab("saved")}>
                            <BookmarkCheck size={15} aria-hidden="true" /> Saved
                          </button>
                        ) : (
                          <button type="button" disabled={busy} onClick={() => saveBookmark(job.id)}>
                            <Bookmark size={15} aria-hidden="true" /> Save
                          </button>
                        )}
                      </div>
                    </div>
                    {job.description && <p className="job-desc">{job.description}</p>}
                    {job.eligibility && <p className="muted">Eligibility: {job.eligibility}</p>}
                    {job.skillLabels?.length > 0 && (
                      <ul className="analyzer-pills">
                        {job.skillLabels.map((s) => <li key={s} className="pill-verified">{s}</li>)}
                      </ul>
                    )}
                    <div className="notif-actions-row job-track-row">
                      {!job.saved?.trackedApplicationId && (
                        confirmId === job.id ? (
                          <>
                            <button type="button" className="primary" disabled={busy} onClick={() => trackJob(job.id)}>
                              I applied externally - add to tracker
                            </button>
                            <button type="button" disabled={busy} onClick={() => setConfirmId(null)}>Cancel</button>
                          </>
                        ) : (
                          <button type="button" className="primary" disabled={busy} onClick={() => setConfirmId(job.id)}>
                            Track application
                          </button>
                        )
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </article>
        ) : (
          <article className="profile-section">
            {saved.length === 0 ? (
              <p className="muted notif-empty">No saved jobs yet. Bookmark listings from the Catalogue tab.</p>
            ) : (
              <ul className="jobs-list">
                {saved.map((item) => (
                  <SavedJobCard
                    key={item.id}
                    item={item}
                    onSaveNotes={saveNotes}
                    onRemove={removeSaved}
                    onTrack={trackJob}
                    busy={busy}
                  />
                ))}
              </ul>
            )}
          </article>
        )}
      </main>
    </>
  );
}
