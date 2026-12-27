import { PageControls } from "./page-controls.jsx";
import React, { useCallback, useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";
import { Sparkles, Trash2 } from "lucide-react";

export default function CareerFeedback({ request }) {
  const [page,setPage] = useState(1);
  const [data, setData] = useState(null);
  const [targetRole, setTargetRole] = useState("");
  const [consent, setConsent] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async (role = targetRole) => {
    setLoading(true);
    setError("");
    try {
      const query = "?" + new URLSearchParams({targetRole:role,page,limit:10});
      setData(await request(`career-feedback${query}`));
    } catch (e) {
      setError(e.message || "Unable to load career feedback.");
    } finally {
      setLoading(false);
    }
  }, [request, targetRole, page]);

  useEffect(() => { load(); }, [load]);

  async function changeRole(value) {
    setTargetRole(value);
    setConsent(false);
    setPage(1);
  }

  async function generate() {
    setError("");
    setNotice("");
    if (!consent) return setError("Review the context preview and consent before generating feedback.");
    if (!data?.provider.configured) return setError("AI service is not configured. Add AI_API_KEY to the server environment.");
    setBusy(true);
    try {
      await request("career-feedback", "POST", { targetRole, consentExternalAi: true });
      setConsent(false);
      setNotice("AI career feedback generated and saved. Application and interview records remain unchanged.");
      await load(targetRole);
    } catch (e) {
      setError(e.message || "Unable to generate career feedback.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteItem(id) {
    setError("");
    try {
      await request("career-feedback/" + id, "DELETE");
      setData((current) => ({ ...current, items: current.items.filter((item) => item.id !== id) }));
      setNotice("Career feedback deleted.");
    } catch (e) {
      setError(e.message || "Unable to delete career feedback.");
    }
  }

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="notif-conn"><Sparkles size={15} aria-hidden="true" /> Career Feedback</span>
        </div>
      </header>
      <main className="wrap settings">
        <div className="line settings-title">
          <div>
            <h1>AI career feedback</h1>
            <p className="muted">
              Get recommendations based on your profile, application stages, saved skill gaps, and mock interview rubric reports.
            </p>
          </div>
        </div>

        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
        {loading && !data ? <p role="status">Loading career feedback...</p> : data && (
          <>
            <article className="profile-section">
              <div className="line analyzer-result-head">
                <div>
                  <h2>Prepare a personalized review</h2>
                  <p className="muted">
                    Provider: {data.provider.configured
                      ? `${data.provider.name}${data.provider.model ? ` · ${data.provider.model}` : ""}`
                      : "Not configured"}
                    {" · "}Daily quota: {data.quota.used}/{data.quota.limit}
                  </p>
                </div>
              </div>
              {!data.provider.configured && (
                <p role="status" className="analyzer-warning">AI service is not configured. Set AI_API_KEY on the server to enable personalized recommendations.</p>
              )}
              {data.provider.name === "Demo mode (simulated)" && (
                <p role="status" className="analyzer-warning">Demo mode is enabled. These career recommendations are simulated.</p>
              )}
              <label>
                Target role
                <select value={targetRole} onChange={(e) => changeRole(e.target.value)} disabled={busy}>
                  <option value="">Use recorded skill gaps only</option>
                  {(data.presets || []).map((role) => <option key={role} value={role}>{role}</option>)}
                </select>
              </label>
              <p className="muted">
                Context to be sent: up to 30 application company/role/stage records, up to 20 mock-interview rubric summaries (not your raw answers), profile skills and experience, verified skills, and the detected skill gaps.
              </p>
              <details className="analyzer-evidence">
                <summary>Review exact context before consent</summary>
                <pre className="analyzer-preview-text">{JSON.stringify(data.contextPreview, null, 2)}</pre>
              </details>
              <p className="muted">
                Application stages and recorded interview scores are user-provided records; AI-generated advice below is a recommendation, not verified career or hiring information. This feature does not alter your records.
              </p>
              <label className="letter-consent-check">
                <input
                  type="checkbox"
                  checked={consent}
                  disabled={!data.provider.configured || busy}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                I reviewed the context above and consent to sending it to {data.provider.name} to generate career feedback.
              </label>
              <button type="button" className="primary" disabled={!consent || busy || !data.provider.configured} onClick={generate}>
                <Sparkles size={15} aria-hidden="true" /> {busy ? "Generating feedback..." : "Generate feedback"}
              </button>
            </article>

            <section>
              <h2>Saved AI recommendations</h2>
              <PageControls meta={data.pagination} go={setPage} busy={loading || busy} />
              {!data.items.length ? <p className="muted">No career feedback generated yet.</p> : data.items.map((item) => (
                <article className="profile-section" key={item.id}>
                  <div className="line analyzer-result-head">
                    <div>
                      <h3>{item.targetRole || "Career review"}</h3>
                      <span className="muted">
                        Generated {new Date(item.createdAt).toLocaleString()} · context included {item.context.applicationsAnalyzed} applications, {item.context.interviewsAnalyzed} interviews, {item.context.skillGapsIdentified} skill gaps
                      </span>
                    </div>
                    <button type="button" className="danger" onClick={() => deleteItem(item.id)}>
                      <Trash2 size={15} aria-hidden="true" /> Delete
                    </button>
                  </div>
                  <h4>AI-generated recommendation (not verified information)</h4>
                  <p>{item.feedback.summary}</p>
                  <div className="profile-grid">
                    <div>
                      <h4>Strengths</h4>
                      <ul>{item.feedback.strengths.map((value, index) => <li key={index}>{value}</li>)}</ul>
                    </div>
                    <div>
                      <h4>Focus areas</h4>
                      <ul>{item.feedback.focusAreas.map((value, index) => <li key={index}>{value}</li>)}</ul>
                    </div>
                    <div>
                      <h4>Skills to improve</h4>
                      <ul>{item.feedback.skillsToImprove.map((value, index) => <li key={index}>{value}</li>)}</ul>
                    </div>
                  </div>
                  <h4>Practical preparation roadmap</h4>
                  <ol>
                    {item.feedback.roadmap.map((week, index) => (
                      <li key={index}>
                        <strong>Week {week.week}: {week.goal}</strong>
                        <ul>{week.actions.map((action, actionIndex) => <li key={actionIndex}>{action}</li>)}</ul>
                      </li>
                    ))}
                  </ol>
                </article>
              ))}
            </section>
          </>
        )}
      </main>
    </>
  );
}
