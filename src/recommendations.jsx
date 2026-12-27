import { Sparkles, SlidersHorizontal, ExternalLink, BookmarkCheck, Bookmark, RotateCcw, EyeOff } from "lucide-react";
import React, { useCallback, useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";


const WEIGHT_LABELS = {
  skills: "Skills",
  role: "Target role",
  experience: "Experience",
  location: "Location",
  workMode: "Work mode",
  salary: "Salary",
};

function formatSalary(salary) {
  if (!salary) return "Not disclosed";
  const fmt = new Intl.NumberFormat("en-IN");
  return `INR ${fmt.format(salary.min)} – ${fmt.format(salary.max)}/yr`;
}

export default function Recommendations({ request, close, onOpenProfile }) {
  const [data, setData] = useState(null);
  const [weights, setWeights] = useState(null);
  const [includeDismissed, setIncludeDismissed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const result = await request("recommendations" + (includeDismissed ? "?includeDismissed=1" : ""));
      setData(result);
      setWeights(result.weights);
    } catch (e) {
      setError(e.message || "Unable to load recommendations.");
    } finally {
      setLoading(false);
    }
  }, [request, includeDismissed]);

  useEffect(() => { load(); }, [load]);

  const weightSum = weights ? Object.values(weights).reduce((s, n) => s + Number(n || 0), 0) : 0;

  async function saveWeights(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    const payload = Object.fromEntries(
      Object.entries(weights).map(([k, v]) => [k, Number(v)]),
    );
    setBusy(true);
    try {
      await request("recommendations/weights", "PUT", payload);
      setNotice("Ranking weights saved and recommendations updated.");
      await load();
    } catch (e) {
      setError(e.message || "Could not save weights.");
    } finally {
      setBusy(false);
    }
  }

  async function saveJob(listingId) {
    setError("");
    setNotice("");
    try {
      await request(`jobs/${listingId}/save`, "POST", {});
      setNotice("Job saved to bookmarks.");
      await load();
    } catch (e) {
      setError(e.message || "Could not save job.");
    }
  }

  async function dismissJob(listingId) {
    setError("");
    setNotice("");
    try {
      await request(`recommendations/${listingId}/dismiss`, "POST");
      setNotice("Listing dismissed from your recommendations.");
      await load();
    } catch (e) {
      setError(e.message || "Could not dismiss listing.");
    }
  }

  async function restoreJob(listingId) {
    setError("");
    setNotice("");
    try {
      await request(`recommendations/${listingId}/dismiss`, "DELETE");
      setNotice("Listing restored.");
      await load();
    } catch (e) {
      setError(e.message || "Could not restore listing.");
    }
  }

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="notif-conn"><Sparkles size={15} aria-hidden="true" /> Recommendations</span>
        </div>
      </header>
      <main className="wrap settings recs-page">
        <div className="line settings-title">
          <div>
            <h1>Personalized job recommendations</h1>
            <p className="muted">
              Transparent preference fit scoring (never hiring probabilities). Expired listings are excluded automatically.
            </p>
          </div>
          <div className="notif-item-actions">
            <button type="button" onClick={onOpenProfile}>Update profile</button>
          </div>
        </div>

        {notice && <p role="status">{notice}</p>}
        {error && (
          <p role="alert">
            {error} {!data && <button type="button" onClick={load}>Retry</button>}
          </p>
        )}

        {loading && !data ? (
          <p role="status">Ranking recommendations...</p>
        ) : data && (
          <>
            <article className="profile-section">
              <details>
                <summary className="rec-weights-summary">
                  <SlidersHorizontal size={15} aria-hidden="true" /> Adjust ranking weights (must total 100 — currently {weightSum})
                </summary>
                <form onSubmit={saveWeights} className="rec-weights-form">
                  <div className="profile-grid">
                    {Object.entries(WEIGHT_LABELS).map(([key, label]) => (
                      <label key={key}>
                        {label}
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="1"
                          value={weights[key]}
                          onChange={(e) => setWeights((prev) => ({ ...prev, [key]: Number(e.target.value) }))}
                        />
                      </label>
                    ))}
                  </div>
                  <p className={weightSum === 100 ? "muted" : "analyzer-warning"}>
                    Total weight: {weightSum}/100
                  </p>
                  <button type="submit" className="primary" disabled={busy || weightSum !== 100}>
                    Save weights &amp; re-rank
                  </button>
                </form>
              </details>

              <div className="notif-toolbar line rec-toolbar">
                <span className="muted">{data.scoreLabel}</span>
                <label className="letter-consent-check">
                  <input
                    type="checkbox"
                    checked={includeDismissed}
                    onChange={(e) => setIncludeDismissed(e.target.checked)}
                  />
                  Show dismissed ({data.dismissedCount})
                </label>
              </div>
            </article>

            {data.items.length === 0 ? (
              <article className="profile-section">
                <p className="muted notif-empty">
                  No active job recommendations yet. Load sample listings in Jobs to see ranked matches.
                </p>
              </article>
            ) : (
              <ul className="jobs-list">
                {data.items.map((item) => {
                  const eligClass =
                    item.eligibility.status === "eligible"
                      ? "pill-match"
                      : item.eligibility.status === "ineligible"
                        ? "pill-miss"
                        : "notif-cat";
                  const eligLabel =
                    item.eligibility.status === "eligible"
                      ? "Eligible"
                      : item.eligibility.status === "ineligible"
                        ? "Ineligible"
                        : "Eligibility unverified";
                  return (
                    <li key={item.listingId} className="profile-section rec-card">
                      <div className="line job-card-head">
                        <div>
                          <div className="doc-meta">
                            <span className="rec-score-pill">Fit: {item.totalScore}/100</span>
                            <span className={eligClass}>{eligLabel}</span>
                            <span className="notif-cat">{item.workMode}</span>
                            {item.dismissed && <span className="muted">Dismissed</span>}
                          </div>
                          <h2>{item.company} — {item.role}</h2>
                          <span className="muted">
                            {item.location || "Location unspecified"} &middot; {formatSalary(item.salary)}
                          </span>
                        </div>
                        <div className="notif-item-actions">
                          {item.sourceUrl && (
                            <a className="job-ext-link" href={item.sourceUrl} target="_blank" rel="noopener noreferrer">
                              <ExternalLink size={14} aria-hidden="true" /> Open original
                            </a>
                          )}
                          {item.savedId ? (
                            <span className="pill-match rec-saved-tag">
                              <BookmarkCheck size={14} aria-hidden="true" /> Saved
                            </span>
                          ) : (
                            <button type="button" onClick={() => saveJob(item.listingId)}>
                              <Bookmark size={14} aria-hidden="true" /> Save
                            </button>
                          )}
                          {item.dismissed ? (
                            <button type="button" onClick={() => restoreJob(item.listingId)}>
                              <RotateCcw size={14} aria-hidden="true" /> Restore
                            </button>
                          ) : (
                            <button type="button" onClick={() => dismissJob(item.listingId)}>
                              <EyeOff size={14} aria-hidden="true" /> Dismiss
                            </button>
                          )}
                        </div>
                      </div>

                      {item.unmetCriteria.length > 0 && (
                        <div className="analyzer-warning">
                          <strong>Unmet criteria:</strong>
                          <ul className="letter-flag-list">
                            {item.unmetCriteria.map((u, i) => <li key={i}>{u}</li>)}
                          </ul>
                        </div>
                      )}

                      {item.unknownFields.length > 0 && (
                        <p className="muted rec-unknown">
                          Unknown fields (scored 0 until provided): {item.unknownFields.join(", ")}.
                        </p>
                      )}

                      <details className="rec-breakdown">
                        <summary>View score breakdown</summary>
                        <div className="analytics-scroll">
                          <table className="doc-stats-table">
                            <thead>
                              <tr>
                                <th scope="col">Factor</th>
                                <th scope="col">Status</th>
                                <th scope="col">Points</th>
                                <th scope="col">Explanation</th>
                              </tr>
                            </thead>
                            <tbody>
                              {Object.entries(WEIGHT_LABELS).map(([key, label]) => {
                                const b = item.breakdown[key];
                                return (
                                  <tr key={key}>
                                    <th scope="row">{label} ({b.weight})</th>
                                    <td>{b.status}</td>
                                    <td>{b.points}/{b.weight}</td>
                                    <td className="rec-detail-cell">{b.detail}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </details>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </main>
    </>
  );
}
