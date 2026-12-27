import { Building2, Shield, ExternalLink, Star, Flag, Trash2 } from "lucide-react";
import React, { useCallback, useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";


function formatSalary(s) {
  const fmt = new Intl.NumberFormat("en-IN");
  return `INR ${fmt.format(s.min)} – ${fmt.format(s.max)}/yr`;
}

export default function Companies({ request, close }) {
  const [directory, setDirectory] = useState(null);
  const [selectedSlug, setSelectedSlug] = useState("");
  const [detail, setDetail] = useState(null);
  const [tab, setTab] = useState("directory");
  const [modQueue, setModQueue] = useState(null);
  const [q, setQ] = useState("");

  // Submit / Edit experience form state
  const [editingId, setEditingId] = useState(null);
  const [role, setRole] = useState("");
  const [difficulty, setDifficulty] = useState("medium");
  const [outcome, setOutcome] = useState("pending");
  const [rating, setRating] = useState(4);
  const [roundsSummary, setRoundsSummary] = useState("");
  const [questionsText, setQuestionsText] = useState("");
  const [tips, setTips] = useState("");

  const [reportTargetId, setReportTargetId] = useState(null);
  const [reportReason, setReportReason] = useState("");
  const [modNote, setModNote] = useState("");

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadDirectory = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const data = await request("companies" + (q.trim() ? "?q=" + encodeURIComponent(q.trim()) : ""));
      setDirectory(data);
    } catch (e) {
      setError(e.message || "Unable to load companies.");
    } finally {
      setLoading(false);
    }
  }, [request, q]);

  const loadDetail = useCallback(async (slug) => {
    if (!slug) return;
    setError("");
    try {
      const data = await request("companies/" + encodeURIComponent(slug));
      setDetail(data);
    } catch (e) {
      setError(e.message || "Unable to load company profile.");
    }
  }, [request]);

  const loadModQueue = useCallback(async () => {
    setError("");
    try {
      setModQueue(await request("companies/moderation"));
    } catch (e) {
      setError(e.message || "Unable to load moderation queue.");
    }
  }, [request]);

  useEffect(() => {
    const timer = setTimeout(loadDirectory, 150);
    return () => clearTimeout(timer);
  }, [loadDirectory]);

  useEffect(() => {
    if (selectedSlug) loadDetail(selectedSlug);
  }, [selectedSlug, loadDetail]);

  useEffect(() => {
    if (tab === "moderation") loadModQueue();
  }, [tab, loadModQueue]);

  function resetForm() {
    setEditingId(null);
    setRole("");
    setDifficulty("medium");
    setOutcome("pending");
    setRating(4);
    setRoundsSummary("");
    setQuestionsText("");
    setTips("");
  }

  function startEdit(exp) {
    setEditingId(exp.id);
    setRole(exp.role);
    setDifficulty(exp.difficulty);
    setOutcome(exp.outcome);
    setRating(exp.rating);
    setRoundsSummary(exp.roundsSummary);
    setQuestionsText((exp.questions || []).join("\n"));
    setTips(exp.tips || "");
    setNotice("Editing your experience will return it to pending moderation before becoming public again.");
  }

  async function submitExperience(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setBusy(true);
    const payload = {
      role,
      difficulty,
      outcome,
      rating: Number(rating),
      roundsSummary,
      questions: questionsText.split("\n").map((l) => l.trim()).filter(Boolean),
      tips,
    };
    try {
      if (editingId) {
        await request("companies/experiences/" + editingId, "PUT", payload);
        setNotice("Edit saved and queued for re-moderation. It remains private until approved.");
      } else {
        await request(`companies/${selectedSlug}/experiences`, "POST", payload);
        setNotice("Anonymized experience submitted! It stays private until approved by a moderator.");
      }
      resetForm();
      await loadDetail(selectedSlug);
      await loadDirectory();
    } catch (e) {
      setError(e.message || "Could not submit experience.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteExperience(id) {
    setError("");
    setNotice("");
    try {
      await request("companies/experiences/" + id, "DELETE");
      setNotice("Experience deleted.");
      if (selectedSlug) await loadDetail(selectedSlug);
      if (tab === "moderation") await loadModQueue();
    } catch (e) {
      setError(e.message || "Could not delete experience.");
    }
  }

  async function submitReport(expId) {
    setError("");
    setNotice("");
    try {
      await request(`companies/experiences/${expId}/report`, "POST", { reason: reportReason });
      setReportTargetId(null);
      setReportReason("");
      setNotice("Report submitted for moderator review.");
      if (selectedSlug) await loadDetail(selectedSlug);
    } catch (e) {
      setError(e.message || "Could not submit report.");
    }
  }

  async function moderate(expId, decision) {
    setError("");
    setNotice("");
    try {
      await request(`companies/moderation/${expId}`, "POST", { decision, note: modNote });
      setModNote("");
      setNotice(`Moderation action "${decision}" applied.`);
      await loadModQueue();
      await loadDirectory();
      if (selectedSlug) await loadDetail(selectedSlug);
    } catch (e) {
      setError(e.message || "Moderation action failed.");
    }
  }

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="notif-conn"><Building2 size={15} aria-hidden="true" /> Companies</span>
        </div>
      </header>
      <main className="wrap settings companies-page">
        <div className="line settings-title">
          <div>
            <h1>Company profiles &amp; interview experiences</h1>
            <p className="muted">
              Official company details are kept separate from anonymized student interview reports. Pending reports stay private until moderated.
            </p>
          </div>
        </div>

        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}

        <div className="view-switch" role="tablist" aria-label="Company sections">
          <button type="button" role="tab" aria-selected={tab === "directory"} aria-pressed={tab === "directory"} onClick={() => { setTab("directory"); setSelectedSlug(""); }}>
            Directory
          </button>
          {directory?.isModerator && (
            <button type="button" role="tab" aria-selected={tab === "moderation"} aria-pressed={tab === "moderation"} onClick={() => setTab("moderation")}>
              <Shield size={15} aria-hidden="true" /> Moderation queue
            </button>
          )}
        </div>

        {tab === "moderation" && directory?.isModerator ? (
          <article className="profile-section">
            <h2>Moderation queue</h2>
            <label className="skill-adhoc-label">
              Optional note for next action
              <input maxLength={300} value={modNote} onChange={(e) => setModNote(e.target.value)} placeholder="Reason shown to author if rejected" />
            </label>
            <h3>Pending review ({modQueue?.pending?.length || 0})</h3>
            {!modQueue?.pending?.length ? <p className="muted">No pending experiences.</p> : (
              <ul className="jobs-list">
                {modQueue.pending.map((exp) => (
                  <li key={exp.id} className="job-card">
                    <strong>{exp.companyName} — {exp.role}</strong>
                    <p className="muted">{exp.difficulty} · {exp.outcome} · Rating {exp.rating}/5</p>
                    <p>{exp.roundsSummary}</p>
                    <div className="notif-actions-row">
                      <button type="button" className="primary" onClick={() => moderate(exp.id, "approve")}>Approve</button>
                      <button type="button" className="danger" onClick={() => moderate(exp.id, "reject")}>Reject</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <h3>Reported posts ({modQueue?.reported?.length || 0})</h3>
            {!modQueue?.reported?.length ? <p className="muted">No reported posts.</p> : (
              <ul className="jobs-list">
                {modQueue.reported.map((exp) => (
                  <li key={exp.id} className="job-card">
                    <strong>{exp.companyName} — {exp.role} ({exp.reportCount} report(s))</strong>
                    <p>{exp.roundsSummary}</p>
                    <ul>
                      {(exp.reportReasons || []).map((r, idx) => <li key={idx} className="muted">{r.reason}</li>)}
                    </ul>
                    <div className="notif-actions-row">
                      <button type="button" onClick={() => moderate(exp.id, "clear_reports")}>Clear reports</button>
                      <button type="button" className="danger" onClick={() => moderate(exp.id, "reject")}>Remove from public</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </article>
        ) : selectedSlug && detail ? (
          <>
            <button type="button" className="company-back-btn" onClick={() => { setSelectedSlug(""); setDetail(null); resetForm(); }}>
              ← Back to company directory
            </button>

            <article className="profile-section">
              <div className="line job-card-head">
                <div>
                  <span className="pill-verified">Official information</span>
                  <h2>{detail.company.name}</h2>
                  {detail.company.eligibility && <p className="muted">Eligibility: {detail.company.eligibility}</p>}
                </div>
                {detail.company.website && (
                  <a className="job-ext-link" href={detail.company.website} target="_blank" rel="noopener noreferrer">
                    <ExternalLink size={14} aria-hidden="true" /> Official website
                  </a>
                )}
              </div>

              <div className="profile-grid">
                <div>
                  <h3>Roles</h3>
                  <ul>{(detail.company.roles || []).map((r) => <li key={r}>{r}</li>)}</ul>
                </div>
                <div>
                  <h3>Recruitment rounds</h3>
                  <ol>{(detail.company.recruitmentRounds || []).map((r) => <li key={r}>{r}</li>)}</ol>
                </div>
                <div>
                  <h3>Salary ranges (with source date)</h3>
                  <ul>
                    {(detail.company.salaryRanges || []).map((s, i) => (
                      <li key={i}>{s.role}: {formatSalary(s)} {s.sourceDate && <span className="muted">(source: {s.sourceDate})</span>}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h3>Preparation resources</h3>
                  <ul>
                    {(detail.company.prepResources || []).map((p, i) => (
                      <li key={i}><a href={p.url} target="_blank" rel="noopener noreferrer">{p.title}</a></li>
                    ))}
                  </ul>
                </div>
              </div>
              {detail.company.interviewQuestions?.length > 0 && (
                <div>
                  <h3>Sample interview questions</h3>
                  <ul>{detail.company.interviewQuestions.map((qItem, i) => <li key={i}>{qItem}</li>)}</ul>
                </div>
              )}
            </article>

            <article className="profile-section">
              <div className="line analyzer-result-head">
                <div>
                  <span className="notif-cat">Anonymized student reports</span>
                  <h2>Interview experiences</h2>
                </div>
                <span className="muted">
                  {detail.stats.count} approved report(s)
                  {detail.stats.averageRating !== null && ` · Avg ${detail.stats.averageRating}/5`}
                </span>
              </div>

              {detail.experiences.length === 0 ? (
                <p className="muted">No approved student experiences yet.</p>
              ) : (
                <ul className="jobs-list">
                  {detail.experiences.map((exp) => (
                    <li key={exp.id} className="job-card">
                      <div className="line job-card-head">
                        <div className="doc-meta">
                          <strong>{exp.role}</strong>
                          <span className="notif-cat">{exp.difficulty}</span>
                          <span className="pill-match">{exp.outcome}</span>
                          <span className="muted"><Star size={13} aria-hidden="true" /> {exp.rating}/5</span>
                        </div>
                        <div className="notif-item-actions">
                          <button type="button" onClick={() => setReportTargetId(reportTargetId === exp.id ? null : exp.id)}>
                            <Flag size={14} aria-hidden="true" /> Report
                          </button>
                        </div>
                      </div>
                      <p>{exp.roundsSummary}</p>
                      {exp.questions?.length > 0 && (
                        <ul>{exp.questions.map((qi, idx) => <li key={idx}>{qi}</li>)}</ul>
                      )}
                      {exp.tips && <p className="muted">Tips: {exp.tips}</p>}
                      {reportTargetId === exp.id && (
                        <div className="company-report-box">
                          <input
                            maxLength={300}
                            placeholder="Reason for reporting this post"
                            value={reportReason}
                            onChange={(e) => setReportReason(e.target.value)}
                          />
                          <button type="button" className="danger" onClick={() => submitReport(exp.id)}>Submit report</button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </article>

            {detail.myExperiences?.length > 0 && (
              <article className="profile-section">
                <h2>Your submissions (private until approved)</h2>
                <ul className="jobs-list">
                  {detail.myExperiences.map((exp) => (
                    <li key={exp.id} className="job-card">
                      <div className="line job-card-head">
                        <div className="doc-meta">
                          <strong>{exp.role}</strong>
                          <span className={exp.status === "approved" ? "pill-match" : exp.status === "rejected" ? "pill-miss" : "notif-cat"}>
                            {exp.status}
                          </span>
                        </div>
                        <div className="notif-item-actions">
                          <button type="button" onClick={() => startEdit(exp)}>Edit</button>
                          <button type="button" className="danger" onClick={() => deleteExperience(exp.id)}>
                            <Trash2 size={14} aria-hidden="true" /> Delete
                          </button>
                        </div>
                      </div>
                      <p>{exp.roundsSummary}</p>
                      {exp.moderationNote && <p className="muted">Moderator note: {exp.moderationNote}</p>}
                    </li>
                  ))}
                </ul>
              </article>
            )}

            <article className="profile-section">
              <h2>{editingId ? "Edit your experience" : "Share anonymized experience"}</h2>
              <p className="muted">Your email and name are never displayed publicly. Submissions stay private until approved by a moderator.</p>
              <form onSubmit={submitExperience}>
                <div className="profile-grid">
                  <label>Role *<input required maxLength={100} value={role} onChange={(e) => setRole(e.target.value)} /></label>
                  <label>
                    Difficulty
                    <select value={difficulty} onChange={(e) => setDifficulty(e.target.value)}>
                      <option value="easy">Easy</option>
                      <option value="medium">Medium</option>
                      <option value="hard">Hard</option>
                    </select>
                  </label>
                  <label>
                    Outcome
                    <select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
                      <option value="pending">Pending</option>
                      <option value="selected">Selected</option>
                      <option value="rejected">Rejected</option>
                      <option value="withdrew">Withdrew</option>
                    </select>
                  </label>
                  <label>
                    Rating (1–5)
                    <input type="number" min="1" max="5" value={rating} onChange={(e) => setRating(e.target.value)} />
                  </label>
                </div>
                <label className="skill-adhoc-label">
                  Rounds summary *
                  <textarea required rows={4} maxLength={1500} value={roundsSummary} onChange={(e) => setRoundsSummary(e.target.value)} />
                </label>
                <label className="skill-adhoc-label">
                  Interview questions (one per line)
                  <textarea rows={3} value={questionsText} onChange={(e) => setQuestionsText(e.target.value)} />
                </label>
                <label className="skill-adhoc-label">
                  Preparation tips (optional)
                  <textarea rows={2} maxLength={1000} value={tips} onChange={(e) => setTips(e.target.value)} />
                </label>
                <div className="notif-actions-row">
                  <button type="submit" className="primary" disabled={busy}>
                    {editingId ? "Save edit (re-queue for review)" : "Submit for moderation"}
                  </button>
                  {editingId && <button type="button" onClick={resetForm}>Cancel edit</button>}
                </div>
              </form>
            </article>
          </>
        ) : (
          <article className="profile-section">
            <label className="skill-adhoc-label">
              Search companies
              <input placeholder="e.g. Nimbus, Kestrel" value={q} onChange={(e) => setQ(e.target.value)} />
            </label>
            {loading && !directory ? (
              <p role="status">Loading company profiles...</p>
            ) : !directory?.items?.length ? (
              <p className="muted notif-empty">No company profiles found.</p>
            ) : (
              <ul className="jobs-list">
                {directory.items.map((c) => (
                  <li key={c.id} className="job-card line">
                    <div>
                      <span className="pill-verified">Official profile</span>
                      <h3>{c.name}</h3>
                      <span className="muted">
                        {(c.roles || []).join(", ") || "Roles pending"} &middot; {c.stats.count} approved report(s)
                        {c.stats.averageRating !== null && ` · Avg ${c.stats.averageRating}/5`}
                      </span>
                    </div>
                    <button type="button" className="primary" onClick={() => setSelectedSlug(c.slug)}>
                      View profile
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </article>
        )}
      </main>
    </>
  );
}
