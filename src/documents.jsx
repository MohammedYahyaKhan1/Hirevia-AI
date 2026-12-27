import { FileText, Upload, Plus, Download, Trash2 } from "lucide-react";
import React, { useCallback, useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";


const TYPE_LABELS = {
  resume: "Resume",
  cover_letter: "Cover letter",
  offer: "Offer letter",
  certificate: "Certificate",
};

const ACCEPT_BY_TYPE = {
  resume: ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  cover_letter: ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  offer: ".pdf,.docx,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg",
  certificate: ".pdf,.docx,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg",
};

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function uploadFormData(formData, retry = true) {
  const response = await fetch("/api/documents", {
    method: "POST",
    headers: { "X-Shortlane": "1" },
    body: formData,
  });
  if (response.status === 401 && retry) {
    const refresh = await fetch("/api/auth/refresh", { method: "POST", headers: { "X-Shortlane": "1" } });
    if (refresh.ok) return uploadFormData(formData, false);
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(result.error || "Upload failed.");
  return result;
}

async function downloadFile(id, filename, retry = true) {
  const response = await fetch("/api/documents/" + encodeURIComponent(id) + "/download", {
    method: "GET",
    headers: { "X-Shortlane": "1" },
  });
  if (response.status === 401 && retry) {
    const refresh = await fetch("/api/auth/refresh", { method: "POST", headers: { "X-Shortlane": "1" } });
    if (refresh.ok) return downloadFile(id, filename, false);
  }
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw Error(err.error || "Download failed.");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename || "document";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Documents({ request, close }) {
  const [data, setData] = useState(null);
  const [filterType, setFilterType] = useState("");
  const [uploadType, setUploadType] = useState("resume");
  const [label, setLabel] = useState("");
  const [baseDocumentId, setBaseDocumentId] = useState("");
  const [file, setFile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async (type = filterType) => {
    setError("");
    setLoading(true);
    try {
      const query = type ? "?type=" + encodeURIComponent(type) : "";
      const result = await request("documents" + query);
      setData(result);
    } catch (e) {
      setError(e.message || "Unable to load documents.");
    } finally {
      setLoading(false);
    }
  }, [request, filterType]);

  useEffect(() => { load(filterType); }, [filterType, load]);

  const resumes = (data?.resumeStats || []);
  const latestPerFamily = [];
  const seenFamilies = new Set();
  for (const r of resumes) {
    if (!seenFamilies.has(r.familyId)) {
      seenFamilies.add(r.familyId);
      latestPerFamily.push(r);
    }
  }

  async function handleUpload(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    if (!file) {
      setError("Choose a file to upload.");
      return;
    }
    const formData = new FormData();
    formData.append("type", uploadType);
    if (label.trim()) formData.append("label", label.trim());
    if (baseDocumentId && uploadType === "resume") formData.append("baseDocumentId", baseDocumentId);
    formData.append("file", file);

    setBusy(true);
    try {
      const saved = await uploadFormData(formData);
      setNotice(
        saved.type === "resume"
          ? `Uploaded immutable resume "${saved.label}" v${saved.version}. Earlier versions and application links are preserved.`
          : `Uploaded ${TYPE_LABELS[saved.type].toLowerCase()} "${saved.label}".`,
      );
      setLabel("");
      setBaseDocumentId("");
      setFile(null);
      event.target.reset();
      await load(filterType);
    } catch (e) {
      setError(e.message || "Upload failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDownload(doc) {
    setError("");
    try {
      await downloadFile(doc.id, doc.originalName);
    } catch (e) {
      setError(e.message || "Could not download file.");
    }
  }

  async function handleDelete(doc) {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await request("documents/" + doc.id, "DELETE");
      setNotice(`Deleted "${doc.label}"${doc.type === "resume" ? ` v${doc.version}` : ""}.`);
      await load(filterType);
    } catch (e) {
      setError(e.message || "Could not delete document.");
    } finally {
      setBusy(false);
    }
  }

  function startNewVersion(doc) {
    setUploadType("resume");
    setBaseDocumentId(doc.id);
    setLabel(doc.label);
    setNotice(`Ready to upload a new immutable version of "${doc.label}". Earlier applications remain linked to v${doc.version}.`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const limitMb = data?.limits?.[uploadType]
    ? Math.round(data.limits[uploadType] / (1024 * 1024))
    : 5;

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="notif-conn"><FileText size={15} aria-hidden="true" /> Private Library</span>
        </div>
      </header>
      <main className="wrap settings documents-page">
        <div className="line settings-title">
          <div>
            <h1>Documents &amp; resume versions</h1>
            <p className="muted">
              Store private resumes, cover letters, offer letters, and certificates outside public assets.
            </p>
          </div>
        </div>

        {notice && <p role="status">{notice}</p>}
        {error && (
          <p role="alert">
            {error} <button type="button" onClick={() => load(filterType)}>Retry</button>
          </p>
        )}

        <article className="profile-section">
          <h2>Upload document</h2>
          <form onSubmit={handleUpload} className="doc-upload-form">
            <div className="profile-grid">
              <label>
                Document type
                <select
                  value={uploadType}
                  onChange={(e) => {
                    setUploadType(e.target.value);
                    if (e.target.value !== "resume") setBaseDocumentId("");
                  }}
                >
                  {Object.entries(TYPE_LABELS).map(([key, text]) => (
                    <option key={key} value={key}>{text}</option>
                  ))}
                </select>
              </label>
              <label>
                Label
                <input
                  maxLength={100}
                  placeholder="e.g. Backend Resume"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </label>
              {uploadType === "resume" && latestPerFamily.length > 0 && (
                <label>
                  Version lineage
                  <select
                    value={baseDocumentId}
                    onChange={(e) => setBaseDocumentId(e.target.value)}
                  >
                    <option value="">New resume (v1)</option>
                    {latestPerFamily.map((r) => (
                      <option key={r.documentId} value={r.documentId}>
                        New version of {r.label} (after v{r.version})
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                File (max {limitMb} MB)
                <input
                  type="file"
                  required
                  accept={ACCEPT_BY_TYPE[uploadType]}
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                />
              </label>
            </div>
            <p className="muted">
              Files are verified by content signature (magic bytes). Resumes and cover letters accept PDF/DOCX; offers and certificates also accept PNG/JPEG. Resume versions are immutable once uploaded.
            </p>
            <button type="submit" className="primary" disabled={busy}>
              <Upload size={16} aria-hidden="true" />
              {busy ? "Uploading..." : "Upload securely"}
            </button>
          </form>
        </article>

        <article className="profile-section">
          <h2>Resume version performance</h2>
          <p className="muted">
            Tracks how many applications use each immutable resume version and how many reached an interview or offer.
          </p>
          {resumes.length === 0 ? (
            <p className="muted">Upload a resume and link it inside an application editor to compare performance.</p>
          ) : (
            <div className="analytics-scroll">
              <table className="doc-stats-table">
                <thead>
                  <tr>
                    <th scope="col">Resume version</th>
                    <th scope="col">Sample size (n)</th>
                    <th scope="col">Interviews</th>
                    <th scope="col">Interview rate</th>
                    <th scope="col">Offers</th>
                  </tr>
                </thead>
                <tbody>
                  {resumes.map((r) => (
                    <tr key={r.documentId}>
                      <th scope="row">
                        <strong>{r.label} v{r.version}</strong>
                        <span className="muted"> ({r.originalName})</span>
                      </th>
                      <td>{r.applicationsCount}</td>
                      <td>{r.interviewsReached}</td>
                      <td>{r.interviewConversionRate !== null ? `${r.interviewConversionRate}%` : "—"}</td>
                      <td>{r.offersCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </article>

        <article className="profile-section">
          <div className="notif-toolbar line">
            <h2>Saved documents</h2>
            <select
              aria-label="Filter by document type"
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
            >
              <option value="">All types</option>
              {Object.entries(TYPE_LABELS).map(([key, text]) => (
                <option key={key} value={key}>{text}</option>
              ))}
            </select>
          </div>

          {loading && !data ? (
            <p role="status">Loading documents...</p>
          ) : !data?.items?.length ? (
            <p className="muted notif-empty">No documents uploaded yet.</p>
          ) : (
            <ul className="doc-list">
              {data.items.map((doc) => (
                <li key={doc.id} className="doc-item line">
                  <div className="doc-item-main">
                    <div className="doc-meta">
                      <span className="notif-cat">{TYPE_LABELS[doc.type] || doc.type}</span>
                      {doc.type === "resume" && (
                        <span className="notif-dot">v{doc.version} · immutable</span>
                      )}
                      <span className="muted">{formatBytes(doc.size)}</span>
                      {doc.linkedCount > 0 && (
                        <span className="muted">Linked to {doc.linkedCount} application(s)</span>
                      )}
                    </div>
                    <strong>{doc.label}</strong>
                    <span className="muted">
                      {doc.originalName} &middot; {new Date(doc.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div className="notif-item-actions">
                    {doc.type === "resume" && (
                      <button type="button" onClick={() => startNewVersion(doc)}>
                        <Plus size={15} aria-hidden="true" /> New version
                      </button>
                    )}
                    <button type="button" onClick={() => handleDownload(doc)}>
                      <Download size={15} aria-hidden="true" /> Download
                    </button>
                    <button
                      type="button"
                      className="danger"
                      disabled={busy || doc.linkedCount > 0}
                      title={doc.linkedCount > 0 ? "Unlink from applications before deleting" : "Delete document"}
                      onClick={() => handleDelete(doc)}
                    >
                      <Trash2 size={15} aria-hidden="true" /> Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </article>
      </main>
    </>
  );
}
