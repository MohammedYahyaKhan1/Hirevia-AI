import { ShieldCheck, Building2 } from "lucide-react";
import { PageControls } from "./page-controls.jsx";
import CampusDemo from "./campus-demo.jsx";
import React, { useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";

import { EligibilityExplanation } from "./eligibility-panel.jsx";
import DriveChat from "./chat.jsx";

function formatInr(amount) {
  if (typeof amount !== "number") return "Not listed";
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(amount);
}

export default function CampusStudent({ request, close, onUpdated, demo, driveId, clearDrive, dashboard }) {
  const [page,setPage] = useState(1);
  const [context, setContext] = useState(null);
  const [institutionId, setInstitutionId] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [eligByDrive, setEligByDrive] = useState({});
  const [eligLoadingId, setEligLoadingId] = useState(null);
  const [myApps, setMyApps] = useState([]);
  const [mySchedules, setMySchedules] = useState([]);
  const [myResults, setMyResults] = useState([]);
  const [resumes, setResumes] = useState([]);
  const [selectedResume, setSelectedResume] = useState({});
  const [consentByDrive, setConsentByDrive] = useState({});

  async function loadExtras() {
    try {
      const [appsData, schedData, resData, docData] = await Promise.all([
        request("campus/my-applications"),
        request("campus/my-schedules").catch(() => ({ items: [] })),
        request("campus/my-results").catch(() => ({ items: [] })),
        request("documents?type=resume").catch(() => ({ items: [] })),
      ]);
      setMyApps(appsData?.items || []);
      setMySchedules(schedData?.items || []);
      setMyResults(resData?.items || []);
      setResumes(docData?.items || []);
    } catch {
      // Non-fatal; context already displays errors.
    }
  }

  async function applyToDrive(driveId) {
    const resumeDocumentId = selectedResume[driveId] || resumes[0]?.id || "";
    const consentToShareResume = Boolean(consentByDrive[driveId]);
    if (!resumeDocumentId) return setError("Upload and select a resume version in Documents before applying.");
    if (!consentToShareResume) return setError("Confirm consent to share your selected resume with the placement office.");
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("campus/drives/" + driveId + "/apply", "POST", {
        resumeDocumentId,
        consentToShareResume: true,
      });
      setNotice("Application submitted! A linked private entry was added to your Applications tracker.");
      await Promise.all([load(), loadExtras()]);
    } catch (e) {
      setError(e.message || "Could not submit drive application.");
      if (e.code === "NOT_ELIGIBLE" && e.evaluation) {
        setEligByDrive((prev) => ({ ...prev, [driveId]: e.evaluation }));
      }
    } finally {
      setBusy(false);
    }
  }

  async function withdrawDriveApp(driveId) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("campus/drives/" + driveId + "/withdraw", "POST");
      setNotice("Drive application withdrawn. Your private tracker entry remains untouched.");
      await loadExtras();
    } catch (e) {
      setError(e.message || "Could not withdraw drive application.");
    } finally {
      setBusy(false);
    }
  }

  async function checkDriveEligibility(driveId) {
    setEligLoadingId(driveId);
    setError("");
    try {
      const data = await request("campus/drives/" + driveId + "/eligibility");
      setEligByDrive((prev) => ({ ...prev, [driveId]: data }));
    } catch (e) {
      setError(e.message || "Could not evaluate eligibility.");
    } finally {
      setEligLoadingId(null);
    }
  }

  async function load() {
    setLoading(true);
    setError("");
    try {
      const data = await request("campus/context?page="+page+"&limit=15"+(driveId && /^[a-f0-9]{24}$/i.test(driveId) ? "&focus="+driveId : ""));
      setContext(data);
      if (onUpdated) onUpdated(data);
    } catch (e) {
      setError(e.message || "Unable to load campus information.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [page]);
  useEffect(() => { loadExtras(); }, []);

  useEffect(() => {
    function incoming(event) {
      if (!busy && event.detail === "campus") { load(); loadExtras(); }
    }
    window.addEventListener("shortlane:remote",incoming);
    return () => window.removeEventListener("shortlane:remote",incoming);
  },[busy,page]);

  async function requestJoin(event) {
    event.preventDefault();
    if (!institutionId) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("campus/memberships/request", "POST", { institutionId });
      setInstitutionId("");
      setNotice("Membership request submitted. A placement officer or admin must approve it.");
      await load();
    } catch (e) {
      setError(e.message || "Could not submit request.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleSharing(membership) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("campus/memberships/" + membership.id + "/sharing", "PATCH", {
        sharingApproved: !membership.sharingApproved,
      });
      setNotice(
        !membership.sharingApproved
          ? "Academic profile sharing enabled for this institution."
          : "Academic profile sharing turned off.",
      );
      await load();
    } catch (e) {
      setError(e.message || "Could not update sharing preference.");
    } finally {
      setBusy(false);
    }
  }

  const memberships = context?.memberships || [];
  const institutions = context?.institutions || [];
  const openDrives = context?.openDrives || [];
  const realDrive = /^[a-f0-9]{24}$/i.test(driveId || "");
  useEffect(() => {
    if (realDrive && context && !loading) {
      const card = document.getElementById("drive-" + driveId);
      if (card) card.scrollIntoView({ block: "center" });
      else setNotice("This drive is no longer open. Check your registrations below.");
      clearDrive();
    }
  }, [context, loading, driveId]);

  return (
    <>
      <header>
        <div className="wrap line">
          <strong><BrandLogo /></strong>
          <span className="muted">Student campus access</span>
        </div>
      </header>
      <main className="wrap campus-page">
        <div className="line settings-title">
          <div>
            <h1>Campus</h1>
            <p className="muted">Manage institution memberships, data sharing consent, and open campus drives.</p>
          </div>
        </div>

        <p className="campus-privacy">
          <ShieldCheck size={17} aria-hidden="true" />
          <span>Your personal applications, private notes, resumes, cover letters, and documents are never shared with placement officers or admins.</span>
        </p>

        {demo && <CampusDemo demo={demo} driveId={realDrive ? null : driveId} clearDrive={clearDrive} dashboard={dashboard} />}
        {loading && <p role="status">Loading campus details...</p>}
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {!loading && error && <button type="button" onClick={load}>Retry</button>}

        {!loading && context && (
          <>
            <article className="profile-section">
              <h2>My memberships</h2>
              {!memberships.length ? (
                <p className="muted">No institution memberships yet. Request to join your college below.</p>
              ) : (
                <ul className="campus-list">
                  {memberships.map((m) => (
                    <li key={m.id} className="campus-list-row">
                      <div>
                        <strong>{m.institutionName}</strong>
                        <span className="campus-meta">
                          <span className={"campus-badge " + m.status}>{m.status}</span>
                          <span className="campus-badge role">{m.role}</span>
                        </span>
                      </div>
                      {m.role === "student" && m.status === "active" && (
                        <label className="campus-consent">
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={Boolean(m.sharingApproved)}
                            onChange={() => toggleSharing(m)}
                          />
                          Share approved academic profile with placement officers
                        </label>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </article>

            <article className="profile-section">
              <h2>Request to join an institution</h2>
              {!institutions.length ? (
                <p className="muted">No institutions have been configured by an admin yet.</p>
              ) : (
                <form className="campus-inline-form" onSubmit={requestJoin}>
                  <label>
                    Institution
                    <select required value={institutionId} onChange={(e) => setInstitutionId(e.target.value)} disabled={busy}>
                      <option value="">Select institution</option>
                      {institutions.map((inst) => (
                        <option key={inst.id} value={inst.id}>
                          {inst.name}{inst.domain ? " (" + inst.domain + ")" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button className="primary" type="submit" disabled={busy || !institutionId}>
                    {busy ? "Submitting..." : "Request student membership"}
                  </button>
                </form>
              )}
            </article>

            <article className="profile-section">
              <h2><Building2 size={18} aria-hidden="true" /> Open campus drives</h2>
              <PageControls meta={context?.pagination} go={setPage} busy={loading || busy} />
              {!openDrives.length ? (
                <p className="muted">No open campus drives are currently listed for your active institution(s).</p>
              ) : (
                <ul className="campus-list">
                  {openDrives.map((d) => (
                    <li id={"drive-" + d.id} key={d.id} className="campus-card">
                      <div className="line">
                        <strong>{d.companyName} — {d.role}</strong>
                        <span className="campus-badge open">{d.status}</span>
                      </div>
                      <p className="muted">{d.institutionName} {d.location} · CTC: {formatInr(d.packageInr)}</p>
                      {d.rounds?.length > 0 && <p className="muted"><strong>Rounds:</strong> {d.rounds.join(" → ")}</p>}
                      {d.eligibility && <p><strong>Eligibility:</strong> {d.eligibility}</p>}
                      {d.description && <p>{d.description}</p>}
                      <p className="muted">
                        {d.scheduleAt && "Drive: " + new Date(d.scheduleAt).toLocaleString("en-IN")}
                        {d.scheduleAt && d.deadline && " · "}
                        {d.deadline && "Deadline: " + new Date(d.deadline).toLocaleString("en-IN")}
                      </p>
                      <div className="campus-actions-row">
                        <button
                          type="button"
                          disabled={eligLoadingId === d.id}
                          onClick={() => checkDriveEligibility(d.id)}
                        >
                          {eligLoadingId === d.id ? "Checking..." : eligByDrive[d.id] ? "Refresh eligibility" : "Check my eligibility"}
                        </button>
                      </div>
                      {eligByDrive[d.id] && (
                        <EligibilityExplanation
                          result={eligByDrive[d.id]}
                          title="Your eligibility explanation"
                        />
                      )}
                      {(() => {
                        const existing = myApps.find((a) => a.driveId === d.id);
                        if (existing) {
                          return (
                            <div className="campus-apply-box">
                              <span className={"campus-badge " + existing.status}>{existing.status === "withdrawn" ? "Withdrawn" : "Registered / Applied"} {existing.shortlistStatus}</span>
                              <span className="muted"> Resume: {existing.resumeLabel} v{existing.resumeVersion}</span>
                              {existing.status === "submitted" && (
                                <button type="button" className="danger" disabled={busy} onClick={() => withdrawDriveApp(d.id)}>
                                  Withdraw
                                </button>
                              )}
                            </div>
                          );
                        }
                        return (
                          <div className="campus-apply-box">
                            <label>
                              Resume version
                              <select
                                value={selectedResume[d.id] || resumes[0]?.id || ""}
                                onChange={(e) => setSelectedResume((prev) => ({ ...prev, [d.id]: e.target.value }))}
                                disabled={busy || !resumes.length}
                              >
                                {!resumes.length && <option value="">No resume uploaded</option>}
                                {resumes.map((r) => (
                                  <option key={r.id} value={r.id}>{r.label} v{r.version}</option>
                                ))}
                              </select>
                            </label>
                            <label className="campus-consent">
                              <input
                                type="checkbox"
                                checked={Boolean(consentByDrive[d.id])}
                                onChange={(e) => setConsentByDrive((prev) => ({ ...prev, [d.id]: e.target.checked }))}
                                disabled={busy}
                              />
                              I consent to share this resume with the placement office for this drive.
                            </label>
                            <button
                              type="button"
                              className="primary"
                              disabled={busy || !resumes.length || !consentByDrive[d.id]}
                              onClick={() => applyToDrive(d.id)}
                            >
                              {busy ? "Submitting..." : "Apply to drive"}
                            </button>
                          </div>
                        );
                      })()}
                    </li>
                  ))}
                </ul>
              )}
            </article>

            {mySchedules.length > 0 && (
              <article className="profile-section">
                <h2>My campus interview schedules ({mySchedules.length})</h2>
                <ul className="campus-list">
                  {mySchedules.map((s) => (
                    <li key={s.id} className="campus-list-row">
                      <div>
                        <strong>{s.companyName} — {s.round}</strong>
                        <div className="muted">
                          {new Date(s.start).toLocaleString("en-IN")} – {new Date(s.end).toLocaleTimeString("en-IN")}
                          {s.location ? " · " + s.location : ""}
                        </div>
                      </div>
                      <span className="campus-badge">{s.attendance}</span>
                    </li>
                  ))}
                </ul>
              </article>
            )}

            <article className="profile-section">
              <h2>My published placement results</h2>
              <p className="muted">Unpublished draft results remain strictly private until your placement office publishes them.</p>
              {!myResults.length ? (
                <p className="muted">No published placement results yet.</p>
              ) : (
                <ul className="campus-list">
                  {myResults.map((r) => (
                    <li key={r.id} className="campus-list-row">
                      <div>
                        <strong>{r.companyName} — {r.role}</strong>
                        <div className="muted">
                          Published {new Date(r.publishedAt).toLocaleString("en-IN")}
                          {r.packageInr !== null ? ` · CTC: ${formatInr(r.packageInr)}` : ""}
                          {r.correctionCount > 0 ? ` · Corrected (${r.correctionCount})` : ""}
                        </div>
                        {r.note && <p>{r.note}</p>}
                      </div>
                      <span className="campus-badge">{r.outcome}</span>
                    </li>
                  ))}
                </ul>
              )}
            </article>

            {myApps.length > 0 && (
              <article className="profile-section">
                <h2>My campus drive applications ({myApps.length})</h2>
                <ul className="campus-list">
                  {myApps.map((a) => (
                    <li key={a.id} className="campus-list-row">
                      <div>
                        <strong>{a.driveSnapshot?.companyName} — {a.driveSnapshot?.role}</strong>
                        <div className="muted">
                          Resume: {a.resumeLabel} v{a.resumeVersion} ·
                          Snapshot: {a.decisionSnapshot?.status} (rule v{a.decisionSnapshot?.ruleVersion ?? 0}) ·
                          Submitted {new Date(a.submittedAt).toLocaleString("en-IN")}
                        </div>
                      </div>
                      <span className="campus-actions-row">
                        <span className={"campus-badge " + a.status}>{a.status}</span>
                        {a.status === "submitted" && (
                          <button type="button" className="danger" disabled={busy} onClick={() => withdrawDriveApp(a.driveId)}>
                            Withdraw
                          </button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </article>
            )}
            <DriveChat request={request} isOfficer={false} drives={openDrives} />
          </>
        )}
      </main>
    </>
  );
}
