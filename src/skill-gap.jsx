import { BookOpenCheck, Trash2, Plus } from "lucide-react";
import React, { useCallback, useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";


function GapTable({ title, rows, emptyText }) {
  return (
    <div className="skill-gap-group">
      <h3>{title} ({rows.length})</h3>
      {rows.length === 0 ? (
        <p className="muted">{emptyText}</p>
      ) : (
        <div className="analytics-scroll">
          <table className="doc-stats-table">
            <thead>
              <tr>
                <th scope="col">Skill</th>
                <th scope="col">Required count</th>
                <th scope="col">Optional count</th>
                <th scope="col">Total frequency</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.skill}>
                  <th scope="row">
                    <strong>{row.label}</strong>
                    <span className="muted"> ({row.sources.map((s) => s.name).join(", ")})</span>
                  </th>
                  <td>{row.requiredCount}</td>
                  <td>{row.optionalCount}</td>
                  <td>{row.totalCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function SkillGap({ request, close }) {
  const [data, setData] = useState(null);
  const [targetRole, setTargetRole] = useState("");
  const [selectedDescIds, setSelectedDescIds] = useState([]);
  const [adHocText, setAdHocText] = useState("");
  const [maxWeeks, setMaxWeeks] = useState(4);
  const [report, setReport] = useState(null);

  const [newTitle, setNewTitle] = useState("");
  const [newCompany, setNewCompany] = useState("");
  const [newText, setNewText] = useState("");

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const result = await request("skill-gap");
      setData(result);
    } catch (e) {
      setError(e.message || "Unable to load skill gap planner.");
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => { load(); }, [load]);

  function toggleDesc(id) {
    setSelectedDescIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  async function saveDescription(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const created = await request("skill-gap/descriptions", "POST", {
        title: newTitle,
        company: newCompany,
        targetRole,
        text: newText,
      });
      setNewTitle("");
      setNewCompany("");
      setNewText("");
      setSelectedDescIds((prev) => [created.id, ...prev]);
      setNotice(`Saved job description "${created.title}".`);
      await load();
    } catch (e) {
      setError(e.message || "Could not save description.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteDescription(id) {
    setError("");
    setNotice("");
    try {
      await request("skill-gap/descriptions/" + id, "DELETE");
      setSelectedDescIds((prev) => prev.filter((item) => item !== id));
      await load();
    } catch (e) {
      setError(e.message || "Could not delete description.");
    }
  }

  async function runAnalyze() {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const result = await request("skill-gap/analyze", "POST", {
        targetRole,
        descriptionIds: selectedDescIds,
        adHocText,
      });
      setReport(result);
      setNotice("Skill gap analysis updated. Suggested skills are kept separate from verified records and profile skills.");
    } catch (e) {
      setError(e.message || "Unable to analyze skill gaps.");
    } finally {
      setBusy(false);
    }
  }

  async function createPlan() {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await request("skill-gap/plan", "POST", {
        targetRole,
        descriptionIds: selectedDescIds,
        adHocText,
        maxWeeks: Number(maxWeeks),
      });
      setNotice("Weekly learning plan created. Checking off tasks updates self-reported progress only and never modifies your resumes.");
      await load();
    } catch (e) {
      setError(e.message || "Unable to generate learning plan.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleTask(planId, taskId, completed) {
    setError("");
    try {
      const updated = await request(`skill-gap/plan/${planId}/tasks/${taskId}`, "PATCH", { completed });
      setData((prev) => ({
        ...prev,
        plans: prev.plans.map((p) => (p.id === planId ? updated : p)),
      }));
    } catch (e) {
      setError(e.message || "Could not update task.");
    }
  }

  async function deletePlan(planId) {
    setError("");
    try {
      await request("skill-gap/plan/" + planId, "DELETE");
      setData((prev) => ({
        ...prev,
        plans: prev.plans.filter((p) => p.id !== planId),
      }));
    } catch (e) {
      setError(e.message || "Could not delete plan.");
    }
  }

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="notif-conn"><BookOpenCheck size={15} aria-hidden="true" /> Skill Gap &amp; Plan</span>
        </div>
      </header>
      <main className="wrap settings skill-gap-page">
        <div className="line settings-title">
          <div>
            <h1>Skill gap &amp; learning plan</h1>
            <p className="muted">
              Compare your skills against a target role or saved job descriptions, normalize aliases, and track a weekly checklist.
            </p>
          </div>
        </div>

        {notice && <p role="status">{notice}</p>}
        {error && (
          <p role="alert">
            {error} {!data && <button type="button" onClick={load}>Retry</button>}
          </p>
        )}

        {loading && !data ? (
          <p role="status">Loading skill gap planner...</p>
        ) : data && (
          <>
            <article className="profile-section">
              <h2>Your current skills</h2>
              <p className="muted">
                Self-reported profile skills and server-verified skills are tracked separately from suggested learning gaps.
              </p>
              <div className="profile-grid skill-current-grid">
                <div>
                  <h3>Self-reported profile skills ({data.selfReportedSkills.length})</h3>
                  {data.selfReportedSkills.length ? (
                    <ul className="analyzer-pills">
                      {data.selfReportedSkills.map((s, idx) => (
                        <li key={idx} className="pill-match">
                          {s.label}{s.raw.toLowerCase() !== s.skill ? ` (from ${s.raw})` : ""}
                        </li>
                      ))}
                    </ul>
                  ) : <p className="muted">None added in Profile settings yet.</p>}
                </div>
                <div>
                  <h3>Verified skills ({data.verifiedSkills.length})</h3>
                  {data.verifiedSkills.length ? (
                    <ul className="analyzer-pills">
                      {data.verifiedSkills.map((s) => (
                        <li key={s.skill} className="pill-verified">{s.label}</li>
                      ))}
                    </ul>
                  ) : <p className="muted">No server-verified skills recorded.</p>}
                </div>
              </div>
            </article>

            <article className="profile-section">
              <h2>Compare against roles or job descriptions</h2>
              <div className="profile-grid">
                <label>
                  Target role preset
                  <select value={targetRole} onChange={(e) => setTargetRole(e.target.value)}>
                    <option value="">None (use descriptions only)</option>
                    {data.presets.map((p) => (
                      <option key={p.name} value={p.name}>{p.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Plan duration (weeks)
                  <input
                    type="number"
                    min="1"
                    max="12"
                    value={maxWeeks}
                    onChange={(e) => setMaxWeeks(e.target.value)}
                  />
                </label>
              </div>

              {data.descriptions.length > 0 && (
                <fieldset className="skill-desc-select">
                  <legend>Saved job descriptions</legend>
                  <ul>
                    {data.descriptions.map((d) => (
                      <li key={d.id} className="line">
                        <label>
                          <input
                            type="checkbox"
                            checked={selectedDescIds.includes(d.id)}
                            onChange={() => toggleDesc(d.id)}
                          />
                          <span>
                            <strong>{d.title}</strong>
                            {d.company && <span className="muted"> — {d.company}</span>}
                          </span>
                        </label>
                        <button
                          type="button"
                          className="danger"
                          aria-label={`Delete saved description ${d.title}`}
                          onClick={() => deleteDescription(d.id)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </fieldset>
              )}

              <label className="skill-adhoc-label">
                Additional pasted description (optional)
                <textarea
                  rows={4}
                  maxLength={10000}
                  placeholder="Include headings like Required: and Nice to have: to separate required vs optional skills."
                  value={adHocText}
                  onChange={(e) => setAdHocText(e.target.value)}
                />
              </label>

              <div className="notif-actions-row">
                <button type="button" className="primary" disabled={busy} onClick={runAnalyze}>
                  Analyze skill gaps
                </button>
                <button type="button" disabled={busy} onClick={createPlan}>
                  <Plus size={15} aria-hidden="true" /> Generate weekly plan
                </button>
              </div>

              <details className="skill-save-details">
                <summary>Save a job description for repeated comparison</summary>
                <form onSubmit={saveDescription}>
                  <div className="profile-grid">
                    <label>
                      Title *
                      <input required maxLength={100} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
                    </label>
                    <label>
                      Company
                      <input maxLength={80} value={newCompany} onChange={(e) => setNewCompany(e.target.value)} />
                    </label>
                  </div>
                  <label>
                    Description text *
                    <textarea required rows={4} maxLength={10000} value={newText} onChange={(e) => setNewText(e.target.value)} />
                  </label>
                  <button type="submit" disabled={busy}>Save description</button>
                </form>
              </details>
            </article>

            {report && (
              <article className="profile-section">
                <div className="line analyzer-result-head">
                  <h2>Suggested skill gaps</h2>
                  <span className="muted">
                    Coverage: {report.summary.coveragePercent !== null ? `${report.summary.coveragePercent}%` : "—"}
                    {" · "}Required {report.summary.requiredMatched}/{report.summary.requiredTotal}
                    {" · "}Optional {report.summary.optionalMatched}/{report.summary.optionalTotal}
                  </span>
                </div>

                {report.aliasMerges.length > 0 && (
                  <p className="muted">
                    Merged aliases: {report.aliasMerges.map((a) => `${a.raw} → ${a.label}`).join(", ")}.
                  </p>
                )}

                <GapTable
                  title="Required skill gaps (ranked by frequency)"
                  rows={report.requiredGaps}
                  emptyText="No missing required skills detected."
                />
                <GapTable
                  title="Optional skill gaps (ranked by frequency)"
                  rows={report.optionalGaps}
                  emptyText="No missing optional skills detected."
                />

                {report.matchedSkills.length > 0 && (
                  <div className="skill-gap-group">
                    <h3>Already covered ({report.matchedSkills.length})</h3>
                    <ul className="analyzer-pills">
                      {report.matchedSkills.map((s) => (
                        <li key={s.skill} className={s.verified ? "pill-verified" : "pill-match"}>
                          {s.label} {s.verified ? "(verified)" : "(self-reported)"}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </article>
            )}

            <article className="profile-section">
              <h2>Weekly learning plans</h2>
              <p className="muted">
                Task progress is self-reported. Completing checklist tasks never alters your profile skills, verified records, or saved resumes.
              </p>
              {data.plans.length === 0 ? (
                <p className="muted notif-empty">No learning plans yet. Run an analysis above and click Generate weekly plan.</p>
              ) : (
                <div className="skill-plans-list">
                  {data.plans.map((plan) => (
                    <section key={plan.id} className="skill-plan-card">
                      <div className="line analyzer-result-head">
                        <div>
                          <h3>{plan.title}</h3>
                          <span className="muted">
                            {plan.progress.completedTasks}/{plan.progress.totalTasks} tasks ({plan.progress.percent}%)
                            {" · "}{plan.progress.completedWeeks}/{plan.progress.totalWeeks} weeks complete
                          </span>
                        </div>
                        <button
                          type="button"
                          className="danger"
                          aria-label={`Delete learning plan ${plan.title}`}
                          onClick={() => deletePlan(plan.id)}
                        >
                          <Trash2 size={15} aria-hidden="true" /> Delete
                        </button>
                      </div>
                      <progress max={100} value={plan.progress.percent} aria-label={`${plan.title} progress`} />
                      <ol className="skill-weeks">
                        {plan.weeks.map((week) => (
                          <li key={week.week} className="skill-week">
                            <div className="line">
                              <strong>Week {week.week}: {week.label}</strong>
                              <span className={week.priority === "required" ? "pill-miss" : "notif-cat"}>
                                {week.priority}
                              </span>
                            </div>
                            <p className="muted">Milestone: {week.milestone}</p>
                            <ul className="skill-tasks">
                              {week.tasks.map((task) => (
                                <li key={task.id}>
                                  <label>
                                    <input
                                      type="checkbox"
                                      checked={task.completed}
                                      onChange={(e) => toggleTask(plan.id, task.id, e.target.checked)}
                                    />
                                    <span className={task.completed ? "task-done" : ""}>{task.title}</span>
                                  </label>
                                </li>
                              ))}
                            </ul>
                          </li>
                        ))}
                      </ol>
                    </section>
                  ))}
                </div>
              )}
            </article>
          </>
        )}
      </main>
    </>
  );
}
