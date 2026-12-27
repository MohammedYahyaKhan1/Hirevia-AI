import { Copy, Download, Trash2, Save, RefreshCw, Sparkles, Eye } from "lucide-react";
import { PageControls } from "./page-controls.jsx";
import React, { useCallback, useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";


async function downloadLetterPdf(id, version, filename, retry = true) {
  const url = `/api/cover-letters/${encodeURIComponent(id)}/pdf?version=${encodeURIComponent(version)}`;
  const response = await fetch(url, { method: "GET", headers: { "X-Shortlane": "1" } });
  if (response.status === 401 && retry) {
    const refresh = await fetch("/api/auth/refresh", { method: "POST", headers: { "X-Shortlane": "1" } });
    if (refresh.ok) return downloadLetterPdf(id, version, filename, false);
  }
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw Error(err.error || "PDF export failed.");
  }
  const blob = await response.blob();
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
}

function LetterCard({ letter, tones, onSave, onRegenerate, onDelete, onError, onNotice, busy, aiConfigured }) {
  const [selectedVersion, setSelectedVersion] = useState(letter.currentVersion);
  const [draft, setDraft] = useState(letter.currentDraft);
  const [regenTone, setRegenTone] = useState(letter.tone);
  const [regenConsent, setRegenConsent] = useState(false);

  useEffect(() => {
    setSelectedVersion(letter.currentVersion);
    setDraft(letter.currentDraft);
    setRegenTone(letter.tone);
  }, [letter.id, letter.currentVersion, letter.currentDraft, letter.tone]);

  const activeVersion =
    letter.versions.find((v) => v.version === selectedVersion) || letter.versions.at(-1);

  function selectVersion(ver) {
    setSelectedVersion(ver);
    const entry = letter.versions.find((v) => v.version === ver);
    if (entry) setDraft(entry.content);
  }

  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(draft);
      onNotice("Draft copied to clipboard.");
    } catch {
      onError("Could not copy automatically. Select the text inside the editor and copy manually.");
    }
  }

  async function exportPdf() {
    try {
      const name = `${letter.company}-${letter.role}-v${activeVersion.version}.pdf`
        .replace(/[^a-zA-Z0-9._-]+/g, "-");
      await downloadLetterPdf(letter.id, activeVersion.version, name);
      onNotice("PDF exported.");
    } catch (e) {
      onError(e.message);
    }
  }

  return (
    <article className="profile-section letter-card">
      <div className="line analyzer-result-head">
        <div>
          <h3>{letter.company} — {letter.role}</h3>
          <span className="muted">
            {letter.documentLabel ? `Resume: ${letter.documentLabel} v${letter.documentVersion}` : "Profile facts only"}
            {" · "}v{letter.currentVersion} ({letter.versions.length} version{letter.versions.length === 1 ? "" : "s"})
            {" · "}Saved privately (never sent automatically)
          </span>
        </div>
        <div className="notif-item-actions">
          <button type="button" onClick={copyDraft}><Copy size={15} aria-hidden="true" /> Copy</button>
          <button type="button" onClick={exportPdf}><Download size={15} aria-hidden="true" /> Export PDF</button>
          <button type="button" className="danger" disabled={busy} onClick={() => onDelete(letter.id)}>
            <Trash2 size={15} aria-hidden="true" /> Delete
          </button>
        </div>
      </div>

      {activeVersion?.missingDetails?.length > 0 && (
        <div className="analyzer-warning">
          <strong>Missing details flagged:</strong>
          <ul className="letter-flag-list">
            {activeVersion.missingDetails.map((m, i) => <li key={i}>{m}</li>)}
          </ul>
        </div>
      )}

      {activeVersion?.warnings?.length > 0 && (
        <div role="alert" className="analyzer-warning letter-warn-gap">
          <strong>Check before using:</strong>
          <ul className="letter-flag-list">
            {activeVersion.warnings.map((w, i) => <li key={i}>{w}</li>)}
          </ul>
        </div>
      )}

      <div className="letter-version-row">
        <label>
          Version history
          <select
            value={selectedVersion}
            onChange={(e) => selectVersion(Number(e.target.value))}
          >
            {letter.versions.map((v) => (
              <option key={v.version} value={v.version}>
                v{v.version} ({v.source === "manual" ? "manual edit" : v.source === "demo" ? "demo · simulated" : `AI · ${v.tone}`}) — {new Date(v.createdAt).toLocaleString()}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="letter-draft-label">
        Editable draft
        <textarea
          rows={11}
          maxLength={8000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>

      <div className="notif-actions-row">
        <button
          type="button"
          className="primary"
          disabled={busy || !draft.trim()}
          onClick={() => onSave(letter.id, draft)}
        >
          <Save size={15} aria-hidden="true" /> Save manual edit as new version
        </button>
      </div>

      <div className="letter-regen-box">
        <div className="profile-grid">
          <label>
            Regenerate tone
            <select value={regenTone} onChange={(e) => setRegenTone(e.target.value)}>
              {tones.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
        </div>
        <label className="letter-consent-check">
          <input
            type="checkbox"
            checked={regenConsent}
            onChange={(e) => setRegenConsent(e.target.checked)}
          />
          Consent to regenerate using only supplied facts (previous manual edits are preserved in version history).
        </label>
        <button
          type="button"
          disabled={busy || !regenConsent || !aiConfigured}
          onClick={() => onRegenerate(letter.id, regenTone)}
        >
          <RefreshCw size={15} aria-hidden="true" /> Regenerate new version
        </button>
      </div>
    </article>
  );
}

export default function CoverLetters({ request, close }) {
  const [page,setPage] = useState(1);
  const [data, setData] = useState(null);
  const [company, setCompany] = useState("");
  const [role, setRole] = useState("");
  const [recruiterName, setRecruiterName] = useState("");
  const [tone, setTone] = useState("professional");
  const [documentId, setDocumentId] = useState("");
  const [jobDescription, setJobDescription] = useState("");
  const [preview, setPreview] = useState(null);
  const [consent, setConsent] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const result = await request("cover-letters?limit=10&page="+page);
      setData(result);
    } catch (e) {
      setError(e.message || "Unable to load cover letters.");
    } finally {
      setLoading(false);
    }
  }, [request, page]);

  useEffect(() => { load(); }, [load]);

  const formPayload = () => ({ company, role, recruiterName, tone, documentId, jobDescription });

  async function runPreview() {
    setError("");
    setNotice("");
    setPreview(null);
    setConsent(false);
    setBusy(true);
    try {
      const result = await request("cover-letters/preview", "POST", formPayload());
      setPreview(result);
      setNotice("Review exactly what will be sent below, then confirm consent to generate.");
    } catch (e) {
      setError(e.message || "Could not prepare preview.");
    } finally {
      setBusy(false);
    }
  }

  async function runGenerate(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    if (!consent) return setError("Confirm consent to generate a cover letter draft.");
    if (!data?.provider.configured) return setError("AI service is not configured. Add AI_API_KEY on the server.");
    setBusy(true);
    try {
      await request("cover-letters/generate", "POST", { ...formPayload(), consentExternalAi: true });
      setPreview(null);
      setConsent(false);
      setNotice("Cover letter draft generated and saved privately. Review and edit before copying or exporting.");
      await load();
    } catch (e) {
      setError(e.message || "Generation failed.");
    } finally {
      setBusy(false);
    }
  }

  async function saveManual(id, content) {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const updated = await request("cover-letters/" + id, "PUT", { content });
      setData((prev) => ({
        ...prev,
        items: prev.items.map((l) => (l.id === id ? updated : l)),
      }));
      setNotice(`Manual edit saved as version v${updated.currentVersion}. Earlier versions were preserved.`);
    } catch (e) {
      setError(e.message || "Could not save draft.");
    } finally {
      setBusy(false);
    }
  }

  async function regenerate(id, nextTone) {
    setError("");
    setNotice("");
    if (!data?.provider.configured) return setError("AI service is not configured. Add AI_API_KEY on the server.");
    setBusy(true);
    try {
      const updated = await request(`cover-letters/${id}/regenerate`, "POST", {
        tone: nextTone,
        consentExternalAi: true,
      });
      setData((prev) => ({
        ...prev,
        items: prev.items.map((l) => (l.id === id ? updated : l)),
      }));
      setNotice(`Regenerated version v${updated.currentVersion}. Previous manual and AI versions were kept.`);
    } catch (e) {
      setError(e.message || "Regeneration failed. Existing saved versions were preserved.");
    } finally {
      setBusy(false);
    }
  }

  async function removeLetter(id) {
    setError("");
    setNotice("");
    try {
      await request("cover-letters/" + id, "DELETE");
      setData((prev) => ({ ...prev, items: prev.items.filter((l) => l.id !== id) }));
      setNotice("Cover letter deleted.");
    } catch (e) {
      setError(e.message || "Could not delete cover letter.");
    }
  }

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="notif-conn"><Sparkles size={15} aria-hidden="true" /> Cover Letters</span>
        </div>
      </header>
      <main className="wrap settings cover-letters-page">
        <div className="line settings-title">
          <div>
            <h1>AI cover letter generator</h1>
            <p className="muted">
              Generate editable drafts strictly from supplied facts, review what will be sent, keep version history, and export PDF. Letters are never sent automatically.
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
          <p role="status">Loading cover letters...</p>
        ) : data && (
          <>
            <article className="profile-section">
              <div className="line analyzer-quota-row">
                <h2>Create cover letter draft</h2>
                <span className="muted">
                  AI service: {data.provider.configured ? `${data.provider.name}${data.provider.model ? ` · ${data.provider.model}` : ""}` : "Not configured"}
                  {" · "}Quota today: {data.quota.used}/{data.quota.limit}
                </span>
              </div>
              {!data.provider.configured && (
                <p role="status" className="analyzer-warning">AI service is not configured. Add AI_API_KEY to the server environment. Saved drafts remain editable and exportable.</p>
              )}
              {data.provider.name === "Demo mode (simulated)" && (
                <p role="status" className="analyzer-warning">Demo mode is enabled. Generated cover letters are simulated.</p>
              )}
              <form onSubmit={runGenerate}>
                <div className="profile-grid">
                  <label>
                    Company *
                    <input required maxLength={80} value={company} onChange={(e) => setCompany(e.target.value)} />
                  </label>
                  <label>
                    Role *
                    <input required maxLength={100} value={role} onChange={(e) => setRole(e.target.value)} />
                  </label>
                  <label>
                    Recruiter name (optional)
                    <input maxLength={100} placeholder="Leave blank to address Hiring Team" value={recruiterName} onChange={(e) => setRecruiterName(e.target.value)} />
                  </label>
                  <label>
                    Tone
                    <select value={tone} onChange={(e) => setTone(e.target.value)}>
                      {data.tones.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </label>
                  <label>
                    Resume version (optional)
                    <select value={documentId} onChange={(e) => setDocumentId(e.target.value)}>
                      <option value="">Profile facts only</option>
                      {data.resumes.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.label} v{r.version}{r.isExtractable ? "" : " (text extraction unavailable)"}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="skill-adhoc-label">
                  Job description (optional)
                  <textarea
                    rows={5}
                    maxLength={10000}
                    placeholder="Paste the job description to ground the draft..."
                    value={jobDescription}
                    onChange={(e) => setJobDescription(e.target.value)}
                  />
                </label>

                <div className="notif-actions-row">
                  <button type="button" disabled={busy} onClick={runPreview}>
                    <Eye size={15} aria-hidden="true" /> Preview what will be sent
                  </button>
                </div>

                {preview && (
                  <div className="analyzer-preview-box">
                    {preview.missingDetails?.length > 0 && (
                      <div className="analyzer-warning">
                        <strong>Missing details flagged:</strong>
                        <ul className="letter-flag-list">
                          {preview.missingDetails.map((m, i) => <li key={i}>{m}</li>)}
                        </ul>
                      </div>
                    )}
                    <p className="muted">
                      Redacted before sending: {preview.redactionCounts.emails} email(s),{" "}
                      {preview.redactionCounts.phones} phone(s), {preview.redactionCounts.urls} URL(s).
                    </p>
                    <pre className="analyzer-preview-text">
                      {JSON.stringify(preview.willSend, null, 2)}
                    </pre>
                    <label className="letter-consent-check">
                      <input
                        type="checkbox"
                        checked={consent}
                        onChange={(e) => setConsent(e.target.checked)}
                      />
                      I reviewed the payload above and consent to generating a draft using only these supplied facts.
                    </label>
                    <button type="submit" className="primary" disabled={busy || !consent || !data.provider.configured}>
                      <Sparkles size={15} aria-hidden="true" />
                      {busy ? "Generating..." : "Generate draft"}
                    </button>
                  </div>
                )}
              </form>
            </article>

            <PageControls meta={data.pagination} go={setPage} busy={loading || busy} />
            {data.items.length === 0 ? (
              <article className="profile-section">
                <p className="muted notif-empty">No saved cover letters yet.</p>
              </article>
            ) : (
              data.items.map((letter) => (
                <LetterCard
                  key={letter.id}
                  letter={letter}
                  tones={data.tones}
                  onSave={saveManual}
                  onRegenerate={regenerate}
                  onDelete={removeLetter}
                  onError={setError}
                  onNotice={setNotice}
                  busy={busy}
                  aiConfigured={data.provider.configured}
                />
              ))
            )}
          </>
        )}
      </main>
    </>
  );
}
