import { Trash2, FileSearch, ShieldCheck } from "lucide-react";
import { PageControls } from "./page-controls.jsx";
import React, { useCallback, useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";


function AnalysisResult({ analysis, onDelete }) {
  const b = analysis.breakdown || {};
  return (
    <article className="profile-section analyzer-result">
      <div className="line analyzer-result-head">
        <div>
          <h2>
            {analysis.documentLabel} v{analysis.documentVersion} &mdash;{" "}
            <span className="analyzer-score">
              {analysis.score !== null ? `${analysis.score}/100` : "—"}
            </span>
          </h2>
          <span className="muted">
            {analysis.targetRole ? `Target: ${analysis.targetRole} · ` : ""}
            {analysis.scoreLabel || "Hirevia AI estimate"} &middot;{" "}
            {new Date(analysis.createdAt).toLocaleString()}
          </span>
        </div>
        {onDelete && (
          <button
            type="button"
            className="danger"
            aria-label={`Delete analysis for ${analysis.documentLabel} v${analysis.documentVersion}`}
            onClick={() => onDelete(analysis.id)}
          >
            <Trash2 size={15} aria-hidden="true" /> Delete
          </button>
        )}
      </div>

      {analysis.suspiciousInstructions && (
        <p role="alert" className="analyzer-warning">
          Embedded instruction-like text was detected in this resume and treated strictly as inert data.
        </p>
      )}

      <div className="analyzer-breakdown">
        <div>
          <span className="muted">Skills ({Math.round((b.skillsWeight ?? 0.6) * 100)}%)</span>
          <strong>{b.skillsScore !== null ? `${b.skillsScore}%` : "N/A"}</strong>
        </div>
        <div>
          <span className="muted">Keywords ({Math.round((b.keywordsWeight ?? 0.4) * 100)}%)</span>
          <strong>{b.keywordsScore !== null ? `${b.keywordsScore}%` : "N/A"}</strong>
        </div>
        <div>
          <span className="muted">Redacted items</span>
          <strong>
            {(analysis.redactionCounts?.emails || 0) +
              (analysis.redactionCounts?.phones || 0) +
              (analysis.redactionCounts?.urls || 0) +
              (analysis.redactionCounts?.postal || 0)}
          </strong>
        </div>
      </div>

      <div className="profile-grid analyzer-terms">
        <div>
          <h3>Matched skills ({b.matchedSkills?.length || 0})</h3>
          {b.matchedSkills?.length ? (
            <ul className="analyzer-pills">
              {b.matchedSkills.map((s) => <li key={s} className="pill-match">{s}</li>)}
            </ul>
          ) : <p className="muted">None detected.</p>}
        </div>
        <div>
          <h3>Missing skills ({b.missingSkills?.length || 0})</h3>
          {b.missingSkills?.length ? (
            <ul className="analyzer-pills">
              {b.missingSkills.map((s) => <li key={s} className="pill-miss">{s}</li>)}
            </ul>
          ) : <p className="muted">None missing.</p>}
        </div>
        <div>
          <h3>Matched keywords ({b.matchedKeywords?.length || 0})</h3>
          {b.matchedKeywords?.length ? (
            <ul className="analyzer-pills">
              {b.matchedKeywords.map((k) => <li key={k} className="pill-match">{k}</li>)}
            </ul>
          ) : <p className="muted">None detected.</p>}
        </div>
        <div>
          <h3>Missing keywords ({b.missingKeywords?.length || 0})</h3>
          {b.missingKeywords?.length ? (
            <ul className="analyzer-pills">
              {b.missingKeywords.map((k) => <li key={k} className="pill-miss">{k}</li>)}
            </ul>
          ) : <p className="muted">None missing.</p>}
        </div>
      </div>

      {b.evidence?.length > 0 && (
        <details className="analyzer-evidence">
          <summary>View matched evidence snippets ({b.evidence.length})</summary>
          <ul>
            {b.evidence.map((ev, idx) => (
              <li key={idx}>
                <strong>{ev.term}</strong> <span className="muted">({ev.kind})</span>: {ev.snippet}
              </li>
            ))}
          </ul>
        </details>
      )}

      {analysis.aiStatus === "completed" && analysis.aiFeedback && (
        <div className="analyzer-ai">
          <h3>AI resume feedback</h3>
          <p>{analysis.aiFeedback.summary}</p>
          {analysis.aiFeedback.strengths?.length > 0 && <>
            <h4>Strengths</h4>
            <ul>{analysis.aiFeedback.strengths.map((item, i) => <li key={i}>{item}</li>)}</ul>
          </>}
          {analysis.aiFeedback.areasForImprovement?.length > 0 && <>
            <h4>Areas to improve</h4>
            <ul>{analysis.aiFeedback.areasForImprovement.map((item, i) => <li key={i}>{item}</li>)}</ul>
          </>}
          {analysis.aiFeedback.formattingIssues?.length > 0 && <>
            <h4>Formatting issues</h4>
            <ul>{analysis.aiFeedback.formattingIssues.map((item, i) => <li key={i}>{item}</li>)}</ul>
          </>}
          <h4>Grammar feedback</h4>
          <ul>
            {analysis.aiFeedback.grammarFeedback.map((g, i) => <li key={i}>{g}</li>)}
          </ul>
          {analysis.aiFeedback.recommendations?.length > 0 && <>
            <h4>Actionable recommendations</h4>
            <ul>{analysis.aiFeedback.recommendations.map((item, i) => <li key={i}>{item}</li>)}</ul>
          </>}
          {analysis.aiFeedback.professionalSummary && <>
            <h4>Suggested professional summary (verify before using)</h4>
            <p>{analysis.aiFeedback.professionalSummary}</p>
          </>}
          {analysis.aiFeedback.improvedProjectDescriptions?.length > 0 && <>
            <h4>Project description rewrites (grounded in supplied resume facts)</h4>
            <ul>{analysis.aiFeedback.improvedProjectDescriptions.map((item, i) => <li key={i}>{item}</li>)}</ul>
          </>}
          <h4>Project improvements</h4>
          <ul>
            {analysis.aiFeedback.projectImprovements.map((p, i) => <li key={i}>{p}</li>)}
          </ul>
        </div>
      )}
      {analysis.aiError && (
        <p role="alert" className="muted">{analysis.aiError}</p>
      )}
    </article>
  );
}

export default function ResumeAnalyzer({ request, close }) {
  const [page,setPage] = useState(1);
  const [data, setData] = useState(null);
  const [documentId, setDocumentId] = useState("");
  const [preview, setPreview] = useState(null);
  const [targetRole, setTargetRole] = useState("");
  const [jobDescription, setJobDescription] = useState("");
  const [useAi, setUseAi] = useState(false);
  const [consentExternalAi, setConsentExternalAi] = useState(false);
  const [latest, setLatest] = useState(null);
  const [compareId, setCompareId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const result = await request("resume-analyzer?limit=10&page="+page);
      setData(result);
      setDocumentId((curr) => curr || result.resumes?.[0]?.id || "");
    } catch (e) {
      setError(e.message || "Unable to load resume analyzer.");
    } finally {
      setLoading(false);
    }
  }, [request, page]);

  useEffect(() => { load(); }, [load]);

  async function runPreview() {
    if (!documentId) return setError("Select a PDF or DOCX resume first.");
    setError("");
    setNotice("");
    setPreview(null);
    setConsentExternalAi(false);
    setBusy(true);
    try {
      const result = await request("resume-analyzer/preview", "POST", { documentId });
      setPreview(result);
      if (result.scanned) {
        setError(result.warning || "This appears to be a scanned PDF with no extractable text.");
      } else {
        setNotice("Text extracted and redacted locally. Review the preview before running analysis.");
      }
    } catch (e) {
      setError(e.message || "Could not extract PDF text.");
    } finally {
      setBusy(false);
    }
  }

  async function runAnalyze(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    if (!documentId) return setError("Select a PDF or DOCX resume first.");
    if (!jobDescription.trim()) return setError("Paste a job description to compare against.");
    if (useAi && !consentExternalAi) {
      return setError("Please confirm consent to send the redacted resume text to the AI provider.");
    }
    setBusy(true);
    try {
      const result = await request("resume-analyzer/analyze", "POST", {
        documentId,
        targetRole,
        jobDescription,
        useAi,
        consentExternalAi,
      });
      setLatest(result);
      setNotice("Analysis complete. Score is a Hirevia AI estimate.");
      await load();
    } catch (e) {
      setError(e.message || "Analysis failed.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteAnalysis(id) {
    setError("");
    try {
      await request("resume-analyzer/" + id, "DELETE");
      if (latest?.id === id) setLatest(null);
      await load();
    } catch (e) {
      setError(e.message || "Could not delete analysis.");
    }
  }

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="notif-conn"><FileSearch size={15} aria-hidden="true" /> Resume Analyzer</span>
        </div>
      </header>
      <main className="wrap settings analyzer-page">
        <div className="line settings-title">
          <div>
            <h1>AI resume analyzer</h1>
            <p className="muted">
              Extract text from PDF or DOCX resumes, review PII redaction, and compare against a job description. The ATS estimate uses a transparent weighted skills-and-keywords rubric.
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
          <p role="status">Loading resume analyzer...</p>
        ) : data && (
          <>
            <article className="profile-section">
              <div className="line analyzer-quota-row">
                <h2>1. Select resume &amp; preview redaction</h2>
                <span className="muted">
                  AI service: {data.provider.configured
                    ? `${data.provider.name}${data.provider.model ? ` · ${data.provider.model}` : ""}`
                    : "Not configured"}
                  {" · "}Quota today: {data.quota.used}/{data.quota.limit}
                </span>
              </div>
              {!data.provider.configured && (
                <p role="status" className="analyzer-warning">
                  AI service is not configured. Add a Gemini API key to the server environment for AI feedback. Deterministic ATS scoring remains available.
                </p>
              )}
              {data.provider.name === "Demo mode (simulated)" && (
                <p role="status" className="analyzer-warning">Demo mode is enabled. All AI feedback is simulated, not provider-generated.</p>
              )}
              {data.resumes.length === 0 ? (
                <p className="muted">No PDF or DOCX resumes found in Documents yet. Upload a resume under Documents first.</p>
              ) : (
                <div className="analyzer-select-row">
                  <label>
                    Saved PDF or DOCX resume
                    <select
                      value={documentId}
                      onChange={(e) => {
                        setDocumentId(e.target.value);
                        setPreview(null);
                        setConsentExternalAi(false);
                      }}
                    >
                      {data.resumes.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.label} v{r.version} ({r.originalName})
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="button" disabled={busy} onClick={runPreview}>
                    <ShieldCheck size={16} aria-hidden="true" />
                    {busy && !preview ? "Extracting..." : "Extract & preview redaction"}
                  </button>
                </div>
              )}

              {preview && !preview.scanned && (
                <div className="analyzer-preview-box">
                  <p className="muted">
                    Redacted before any AI call: {preview.redactionCounts.emails} email(s),{" "}
                    {preview.redactionCounts.phones} phone(s), {preview.redactionCounts.urls} URL(s),{" "}
                    {preview.redactionCounts.postal} postal code(s).
                  </p>
                  {preview.suspiciousInstructions && (
                    <p role="alert" className="analyzer-warning">
                      Notice: instruction-like text detected in the PDF. It will be treated strictly as inert data.
                    </p>
                  )}
                  <pre className="analyzer-preview-text">{preview.redactedPreview}</pre>
                </div>
              )}
            </article>

            {data.resumes.length > 0 && (
              <article className="profile-section">
                <h2>2. Compare with job description</h2>
                <form onSubmit={runAnalyze}>
                  <label>
                    Target job role (optional)
                    <input
                      maxLength={100}
                      placeholder="e.g. Backend Developer"
                      value={targetRole}
                      onChange={(e) => setTargetRole(e.target.value)}
                    />
                  </label>
                  <label>
                    Job description
                    <textarea
                      required
                      rows={6}
                      maxLength={10000}
                      placeholder="Paste the job description requirements here..."
                      value={jobDescription}
                      onChange={(e) => setJobDescription(e.target.value)}
                    />
                  </label>
                  <p className="muted">
                    Scoring formula: 60% weighted skills match + 40% weighted keyword match (100% to whichever bucket is present if the other is empty). Always labeled a Hirevia AI estimate.
                  </p>
                  <div className="checks notif-global-checks">
                    <label>
                      <input
                        type="checkbox"
                        checked={useAi}
                        disabled={!data.provider.configured}
                        onChange={(e) => {
                          setUseAi(e.target.checked);
                          if (!e.target.checked) setConsentExternalAi(false);
                        }}
                      />
                      Include AI strengths, formatting review &amp; personalized improvements (uses daily quota)
                    </label>
                    {useAi && (
                      <label>
                        <input
                          type="checkbox"
                          checked={consentExternalAi}
                          onChange={(e) => setConsentExternalAi(e.target.checked)}
                        />
                        I reviewed the redaction preview and consent to sending my redacted resume text, target role, and job description to {data.provider.name}. Uploaded content is treated as untrusted data and no experience should be invented.
                      </label>
                    )}
                  </div>
                  <button type="submit" className="primary" disabled={busy || preview?.scanned}>
                    {busy ? "Analyzing..." : "Analyze resume"}
                  </button>
                </form>
              </article>
            )}

            {latest && <AnalysisResult analysis={latest} onDelete={deleteAnalysis} />}

            {data.analyses.filter((a) => a.id !== latest?.id).length > 0 && (
              <section className="analyzer-history">
                <h2>Previous analyses</h2>
              <PageControls meta={data.pagination} go={setPage} busy={loading || busy} />
                <label>
                  Compare result with
                  <select value={compareId} onChange={(e) => setCompareId(e.target.value)}>
                    <option value="">Choose a previous analysis</option>
                    {data.analyses.filter((a) => a.id !== latest?.id).map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.documentLabel} v{a.documentVersion} · {new Date(a.createdAt).toLocaleDateString()}
                      </option>
                    ))}
                  </select>
                </label>
                {compareId && (() => {
                  const previous = data.analyses.find((a) => a.id === compareId);
                  const current = latest || data.analyses[0];
                  if (!previous || !current) return null;
                  const delta = current.score - previous.score;
                  return (
                    <article className="profile-section">
                      <h3>ATS estimate comparison</h3>
                      <p>
                        {previous.score}/100 → {current.score}/100
                        {" · "}{delta > 0 ? `+${delta}` : delta} points
                      </p>
                      <p className="muted">
                        Missing skills changed from {previous.breakdown.missingSkills.length} to {current.breakdown.missingSkills.length};
                        {" "}missing keywords changed from {previous.breakdown.missingKeywords.length} to {current.breakdown.missingKeywords.length}.
                      </p>
                    </article>
                  );
                })()}
                {data.analyses
                  .filter((a) => a.id !== latest?.id)
                  .map((a) => (
                    <AnalysisResult key={a.id} analysis={a} onDelete={deleteAnalysis} />
                  ))}
              </section>
            )}
          </>
        )}
      </main>
    </>
  );
}
