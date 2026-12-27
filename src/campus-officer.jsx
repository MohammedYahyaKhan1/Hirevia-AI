import { Building2, ClipboardList, Users, CalendarDays, MessageSquare, FileBarChart2, ShieldCheck } from "lucide-react";
import { PageControls } from "./page-controls.jsx";
import React, { useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";

import { EligibilityBadge, EligibilityExplanation } from "./eligibility-panel.jsx";
import OfficerShortlist from "./officer-shortlist.jsx";
import DriveChat from "./chat.jsx";

const BLANK_RULE = {
  minCgpa: "",
  cgpaScale: "10",
  maxBacklogs: "",
  branches: "",
  graduationYears: "",
  qualifications: "",
  note: "",
};

function ruleToForm(rule) {
  return {
    minCgpa: rule?.minCgpa ?? "",
    cgpaScale: String(rule?.cgpaScale ?? 10),
    maxBacklogs: rule?.maxBacklogs ?? "",
    branches: (rule?.branches || []).join(", "),
    graduationYears: (rule?.graduationYears || []).join(", "),
    qualifications: (rule?.qualifications || []).join(", "),
    note: "",
  };
}

function formToRule(form) {
  return {
    minCgpa: form.minCgpa === "" ? null : Number(form.minCgpa),
    cgpaScale: Number(form.cgpaScale || 10),
    maxBacklogs: form.maxBacklogs === "" ? null : Number(form.maxBacklogs),
    branches: form.branches.split(",").map((s) => s.trim()).filter(Boolean),
    graduationYears: form.graduationYears.split(",").map((s) => s.trim()).filter(Boolean).map(Number),
    qualifications: form.qualifications.split(",").map((s) => s.trim()).filter(Boolean),
  };
}

const TABS = [
  ["overview", "Overview", Building2],
  ["drives", "Drives", ClipboardList],
  ["students", "Approved students", Users],
  ["schedules", "Schedules", CalendarDays],
  ["messages", "Messages", MessageSquare],
  ["reports", "Reports", FileBarChart2],
];

const BLANK_DRIVE = {
  companyName: "",
  role: "",
  location: "",
  packageInr: "",
  rounds: "",
  eligibility: "",
  description: "",
  scheduleAt: "",
  deadline: "",
  status: "draft",
};

function toInputDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function CampusOfficer({ request, user, logout, canStudent, switchToStudent, canAdmin, switchToAdmin }) {
  const [institutions, setInstitutions] = useState([]);
  const [institutionId, setInstitutionId] = useState("");
  const [tab, setTab] = useState("overview");
  const [overview, setOverview] = useState(null);
  const [page,setPage] = useState(1);
  const [driveMeta,setDriveMeta] = useState(null);
  const [drives, setDrives] = useState([]);
  const [studentsData, setStudentsData] = useState(null);
  const [schedules, setSchedules] = useState([]);
  const [reports, setReports] = useState(null);
  const [driveForm, setDriveForm] = useState(BLANK_DRIVE);
  const [editingId, setEditingId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [eligDrive, setEligDrive] = useState(null);
  const [eligData, setEligData] = useState(null);
  const [ruleForm, setRuleForm] = useState(BLANK_RULE);
  const [previewData, setPreviewData] = useState(null);
  const [appsDrive, setAppsDrive] = useState(null);
  const [appsData, setAppsData] = useState(null);
  const [shortlistDrive, setShortlistDrive] = useState(null);
  const [placementReport, setPlacementReport] = useState(null);

  async function transitionDrive(drive, action) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await request("officer/drives/" + drive.id + "/transition", "POST", { action });
      setNotice(`Drive status updated to ${updated.status}.`);
      await loadTab("drives", institutionId);
    } catch (e) {
      setError(e.message || "Could not transition drive.");
    } finally {
      setBusy(false);
    }
  }

  async function openApplicants(drive) {
    setAppsDrive(drive);
    setError("");
    setNotice("");
    try {
      setAppsData(await request("officer/drives/" + drive.id + "/applications"));
    } catch (e) {
      setError(e.message || "Could not load applicants.");
    }
  }
  const [verifyId, setVerifyId] = useState(null);
  const [verifyForm, setVerifyForm] = useState({ cgpa: "", cgpaScale: "10", backlogCount: "", branch: "", graduationYear: "", qualification: "" });

  async function openEligibility(drive) {
    setEligDrive(drive);
    setPreviewData(null);
    setError("");
    setNotice("");
    try {
      const data = await request("officer/drives/" + drive.id + "/eligibility");
      setEligData(data);
      setRuleForm(ruleToForm(data.rule));
    } catch (e) {
      setError(e.message || "Could not load eligibility rules.");
    }
  }

  async function previewEligibility(event) {
    event.preventDefault();
    if (!eligDrive) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await request("officer/drives/" + eligDrive.id + "/eligibility/preview", "POST", {
        rule: formToRule(ruleForm),
      });
      setPreviewData(data);
      setNotice("Preview updated. Save to publish a new rule version.");
    } catch (e) {
      setError(e.message || "Could not preview eligibility rule.");
    } finally {
      setBusy(false);
    }
  }

  async function saveEligibilityRule() {
    if (!eligDrive) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const saved = await request("officer/drives/" + eligDrive.id + "/eligibility", "PUT", {
        rule: formToRule(ruleForm),
        note: ruleForm.note,
      });
      setNotice("Saved eligibility rule v" + saved.version + ".");
      setPreviewData(null);
      await openEligibility(eligDrive);
    } catch (e) {
      setError(e.message || "Could not save eligibility rule.");
    } finally {
      setBusy(false);
    }
  }

  function startVerifyStudent(s) {
    const v = s.verifiedAcademic || {};
    setVerifyId(s.membershipId);
    setVerifyForm({
      cgpa: v.cgpa ?? s.cgpa ?? "",
      cgpaScale: String(v.cgpaScale ?? s.cgpaScale ?? 10),
      backlogCount: v.backlogCount ?? "",
      branch: v.branch ?? s.branch ?? "",
      graduationYear: v.graduationYear ?? s.graduationYear ?? "",
      qualification: v.qualification ?? "",
    });
  }

  async function saveVerifiedStudent(event) {
    event.preventDefault();
    if (!verifyId) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("officer/memberships/" + verifyId + "/verified-academic", "PUT", {
        cgpa: verifyForm.cgpa === "" ? null : Number(verifyForm.cgpa),
        cgpaScale: Number(verifyForm.cgpaScale || 10),
        backlogCount: verifyForm.backlogCount === "" ? null : Number(verifyForm.backlogCount),
        branch: verifyForm.branch || null,
        graduationYear: verifyForm.graduationYear === "" ? null : Number(verifyForm.graduationYear),
        qualification: verifyForm.qualification || null,
      });
      setVerifyId(null);
      setNotice("Verified academic record saved.");
      await loadTab("students", institutionId);
    } catch (e) {
      setError(e.message || "Could not save verified academic record.");
    } finally {
      setBusy(false);
    }
  }

  async function loadInstitutions() {
    setLoading(true);
    setError("");
    try {
      const data = await request("officer/institutions");
      setInstitutions(data.items || []);
      if (data.items?.length) {
        setInstitutionId((prev) => prev || data.items[0].id);
      } else {
        setLoading(false);
      }
    } catch (e) {
      setError(e.message || "Unable to load officer institutions.");
      setLoading(false);
    }
  }

  async function loadTab(activeTab = tab, activeInst = institutionId) {
    if (!activeInst) return;
    setLoading(true);
    setError("");
    const q = "?institutionId=" + encodeURIComponent(activeInst);
    try {
      if (activeTab === "overview") setOverview(await request("officer/overview" + q));
      else if (activeTab === "drives") {
        const data=await request("officer/drives"+q+"&limit=15&page="+page);
        setDrives(data.items); setDriveMeta(data.pagination);
      }
      else if (activeTab === "students") setStudentsData(await request("officer/students" + q));
      else if (activeTab === "schedules") setSchedules((await request("officer/schedules" + q)).items || []);
      else if (activeTab === "messages") setDrives((await request("officer/drives" + q)).items || []);
      else if (activeTab === "reports") {
        const [baseRep, placeRep] = await Promise.all([
          request("officer/reports" + q),
          request("officer/placement-report" + q),
        ]);
        setReports(baseRep);
        setPlacementReport(placeRep);
      }
    } catch (e) {
      setError(e.message || "Unable to load officer data.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadInstitutions();
  }, []);

  useEffect(() => {
    if (institutionId) loadTab(tab, institutionId);
  }, [tab, institutionId, page]);

  async function saveDrive(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    const payload = {
      ...driveForm,
      institutionId,
      packageInr: driveForm.packageInr === "" ? null : Number(driveForm.packageInr),
      rounds: driveForm.rounds.split(",").map((s) => s.trim()).filter(Boolean),
      scheduleAt: driveForm.scheduleAt ? new Date(driveForm.scheduleAt).toISOString() : null,
      deadline: driveForm.deadline ? new Date(driveForm.deadline).toISOString() : null,
    };
    try {
      if (editingId) {
        await request("officer/drives/" + editingId, "PUT", payload);
        setNotice("Drive updated.");
      } else {
        await request("officer/drives", "POST", payload);
        setNotice("Drive created.");
      }
      setDriveForm(BLANK_DRIVE);
      setEditingId(null);
      await loadTab("drives", institutionId);
    } catch (e) {
      setError(e.message || "Could not save drive.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteDrive(drive) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("officer/drives/" + drive.id, "DELETE");
      setNotice("Drive deleted.");
      await loadTab("drives", institutionId);
    } catch (e) {
      setError(e.message || "Could not delete drive.");
    } finally {
      setBusy(false);
    }
  }

  async function updateStudentMembership(membershipId, status) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("officer/memberships/" + membershipId, "PATCH", { status });
      setNotice("Student membership marked " + status + ".");
      await loadTab("students", institutionId);
    } catch (e) {
      setError(e.message || "Could not update membership.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="campus-header">
        <div className="wrap line">
          <strong><BrandLogo suffix="Placement Officer" /></strong>
          <div className="campus-header-actions">
            {canAdmin && <button type="button" onClick={switchToAdmin}>Admin dashboard</button>}
            {canStudent && <button type="button" onClick={switchToStudent}>Student view</button>}
            <span className="muted">{user?.email}</span>
            <button type="button" onClick={logout}>Sign out</button>
          </div>
        </div>
      </header>

      <main className="wrap campus-page">
        <div className="line settings-title">
          <div>
            <h1>Placement officer dashboard</h1>
            <p className="muted">Manage campus drives, approved student profiles, schedules, and aggregate reports.</p>
          </div>
          {institutions.length > 0 && (
            <label className="campus-picker">
              Institution
              <select value={institutionId} onChange={(e) => setInstitutionId(e.target.value)}>
                {institutions.map((inst) => (
                  <option key={inst.id} value={inst.id}>{inst.name}</option>
                ))}
              </select>
            </label>
          )}
        </div>

        <nav className="campus-tabs" aria-label="Placement officer navigation">
          {TABS.map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              aria-current={tab === id ? "page" : undefined}
              className={tab === id ? "active" : ""}
              onClick={() => setTab(id)}
            >
              <Icon size={16} aria-hidden="true" /> {label}
            </button>
          ))}
        </nav>

        <p className="campus-privacy">
          <ShieldCheck size={17} aria-hidden="true" />
          <span>Only students who have active membership and approved profile sharing appear here. Private notes, applications, and documents are never exposed.</span>
        </p>

        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {loading && <p role="status">Loading...</p>}
        {!loading && !institutions.length && (
          <article className="profile-section">
            <p>No active institution assignments found for your officer account.</p>
          </article>
        )}

        {!loading && institutionId && tab === "overview" && overview && (
          <section className="campus-stats" aria-label="Institution overview counts">
            {[
              ["Total drives", overview.counts.totalDrives],
              ["Open drives", overview.counts.openDrives],
              ["Upcoming scheduled", overview.counts.upcomingDrives],
              ["Approved students", overview.counts.approvedStudents],
              ["Pending requests", overview.counts.pendingStudents],
            ].map(([label, value]) => (
              <article key={label} className="profile-section">
                <span className="muted">{label}</span>
                <strong className="campus-stat-value">{value}</strong>
              </article>
            ))}
          </section>
        )}

        {!loading && institutionId && tab === "drives" && (
          <>
            <article className="profile-section">
              <h2>{editingId ? "Edit campus drive" : "Create campus drive"}</h2>
              <form onSubmit={saveDrive}>
                <fieldset disabled={busy}>
                  <div className="profile-grid">
                    <label>Company *<input required maxLength={100} value={driveForm.companyName} onChange={(e) => setDriveForm({ ...driveForm, companyName: e.target.value })} /></label>
                    <label>Role *<input required maxLength={100} value={driveForm.role} onChange={(e) => setDriveForm({ ...driveForm, role: e.target.value })} /></label>
                    <label>Location<input maxLength={160} value={driveForm.location || ""} onChange={e => setDriveForm({ ...driveForm, location: e.target.value })} /></label>
                    <label>Annual CTC (INR)<input type="number" min="0" step="1" value={driveForm.packageInr} onChange={(e) => setDriveForm({ ...driveForm, packageInr: e.target.value })} /></label>
                    <label>Rounds (comma-separated)<input value={driveForm.rounds} onChange={(e) => setDriveForm({ ...driveForm, rounds: e.target.value })} placeholder="OA, Technical, HR" /></label>
                    <label>Status
                      <select value={driveForm.status} onChange={(e) => setDriveForm({ ...driveForm, status: e.target.value })}>
                        <option value="draft">Draft</option>
                        <option value="open">Published (Open)</option>
                        <option value="closed">Closed</option>
                      </select>
                    </label>
                    <label>Schedule date &amp; time<input type="datetime-local" value={driveForm.scheduleAt} onChange={(e) => setDriveForm({ ...driveForm, scheduleAt: e.target.value })} /></label>
                    <label>Application deadline<input type="datetime-local" value={driveForm.deadline} onChange={(e) => setDriveForm({ ...driveForm, deadline: e.target.value })} /></label>
                    <label>Eligibility<input maxLength={500} value={driveForm.eligibility} onChange={(e) => setDriveForm({ ...driveForm, eligibility: e.target.value })} /></label>
                    <label>Description<textarea maxLength={1500} value={driveForm.description} onChange={(e) => setDriveForm({ ...driveForm, description: e.target.value })} /></label>
                  </div>
                </fieldset>
                <div className="campus-actions-row">
                  <button className="primary" type="submit" disabled={busy}>{busy ? "Saving..." : editingId ? "Update drive" : "Create drive"}</button>
                  {editingId && (
                    <button type="button" onClick={() => { setEditingId(null); setDriveForm(BLANK_DRIVE); }}>Cancel edit</button>
                  )}
                </div>
              </form>
            </article>

            <article className="profile-section">
              <h2>Institution drives</h2>
              <PageControls meta={driveMeta} go={setPage} busy={busy || loading} />
              {!drives.length ? (
                <p className="muted">No drives created yet for this institution.</p>
              ) : (
                <ul className="campus-list">
                  {drives.map((d) => (
                    <li key={d.id} className="campus-card">
                      <div className="line">
                        <strong>{d.companyName} — {d.role}</strong>
                        <span className={"campus-badge " + d.status}>{d.status}</span>
                      </div>
                      <p className="muted">
                        {d.packageInr !== null ? `CTC: INR ${d.packageInr.toLocaleString("en-IN")}` : "CTC not listed"}
                        {d.deadline && " · Deadline " + new Date(d.deadline).toLocaleString("en-IN")}
                        {d.scheduleAt && " · Scheduled " + new Date(d.scheduleAt).toLocaleString("en-IN")}
                      </p>
                      {d.rounds?.length > 0 && <p className="muted"><strong>Rounds:</strong> {d.rounds.join(" → ")}</p>}
                      {d.eligibility && <p>{d.eligibility}</p>}
                      <div className="campus-actions-row">
                        {d.status !== "archived" && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(d.id);
                              setDriveForm({
                                companyName: d.companyName,
                                role: d.role,
                                packageInr: d.packageInr ?? "",
                                rounds: (d.rounds || []).join(", "),
                                eligibility: d.eligibility || "",
                                description: d.description || "",
                                scheduleAt: toInputDateTime(d.scheduleAt),
                                deadline: toInputDateTime(d.deadline),
                                status: d.status,
                              });
                            }}
                          >
                            Edit
                          </button>
                        )}
                        {d.status === "draft" && (
                          <button type="button" className="primary" disabled={busy} onClick={() => transitionDrive(d, "publish")}>Publish</button>
                        )}
                        {d.status === "open" && (
                          <button type="button" disabled={busy} onClick={() => transitionDrive(d, "close")}>Close</button>
                        )}
                        {d.status === "closed" && (
                          <button type="button" disabled={busy} onClick={() => transitionDrive(d, "reopen")}>Reopen</button>
                        )}
                        {d.status !== "archived" && (
                          <button type="button" disabled={busy} onClick={() => transitionDrive(d, "archive")}>Archive</button>
                        )}
                        <button type="button" onClick={() => openEligibility(d)}>Eligibility rules</button>
                        <button type="button" onClick={() => setShortlistDrive(d)}>Shortlist / Results</button>
                        <button type="button" onClick={() => openApplicants(d)}>Applicants</button>
                        {d.status !== "archived" && (
                          <button type="button" className="danger" disabled={busy} onClick={() => deleteDrive(d)}>Delete</button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </article>

            {shortlistDrive && (
              <OfficerShortlist
                request={request}
                drive={shortlistDrive}
                close={() => setShortlistDrive(null)}
              />
            )}

            {appsDrive && appsData && (
              <article className="profile-section" aria-label="Drive applicants">
                <div className="line">
                  <h2>Applicants — {appsDrive.companyName} ({appsDrive.role})</h2>
                  <button type="button" onClick={() => { setAppsDrive(null); setAppsData(null); }}>Close</button>
                </div>
                <p className="muted">
                  Total: {appsData.counts.total} · Submitted: {appsData.counts.submitted} · Withdrawn: {appsData.counts.withdrawn}.
                  Decision snapshots are frozen at submission time. Private tracker notes and stage edits are never shared.
                </p>
                {!appsData.items.length ? (
                  <p className="muted">No student applications submitted for this drive yet.</p>
                ) : (
                  <div className="campus-table-wrap">
                    <table className="campus-table">
                      <thead>
                        <tr>
                          <th>Student</th>
                          <th>Status</th>
                          <th>Snapshot</th>
                          <th>Resume</th>
                          <th>Submitted</th>
                        </tr>
                      </thead>
                      <tbody>
                        {appsData.items.map((a) => (
                          <tr key={a.id}>
                            <td><strong>{a.studentName || "—"}</strong><div className="muted">{a.studentEmail}</div></td>
                            <td><span className={"campus-badge " + a.status}>{a.status}</span></td>
                            <td>
                              {a.decisionSnapshot ? (
                                <>
                                  <EligibilityBadge status={a.decisionSnapshot.status} />
                                  <div className="muted">Rule v{a.decisionSnapshot.ruleVersion}</div>
                                </>
                              ) : "—"}
                            </td>
                            <td>
                              {a.canDownloadResume ? (
                                <a className="job-ext-link" href={"/api/officer/drive-applications/" + a.id + "/resume"}>
                                  {a.resumeLabel} v{a.resumeVersion}
                                </a>
                              ) : (
                                <span className="muted">Consent revoked / withdrawn</span>
                              )}
                            </td>
                            <td>{new Date(a.submittedAt).toLocaleString("en-IN")}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </article>
            )}

            {eligDrive && eligData && (
              <article className="profile-section" aria-label="Eligibility rule editor">
                <div className="line">
                  <h2>Eligibility rules — {eligDrive.companyName} ({eligDrive.role})</h2>
                  <button type="button" onClick={() => { setEligDrive(null); setEligData(null); setPreviewData(null); }}>Close</button>
                </div>
                <p className="muted">
                  Active version: {eligData.activeVersion ? "v" + eligData.activeVersion : "None (all criteria open)"} ·
                  Incompatible CGPA scales and unverified self-reported values are flagged as <strong>Needs verification</strong>.
                </p>
                <form onSubmit={previewEligibility}>
                  <fieldset disabled={busy}>
                    <div className="profile-grid">
                      <label>Minimum CGPA<input type="number" step="0.01" min="0" value={ruleForm.minCgpa} onChange={(e) => setRuleForm({ ...ruleForm, minCgpa: e.target.value })} placeholder="7.5" /></label>
                      <label>CGPA scale
                        <select value={ruleForm.cgpaScale} onChange={(e) => setRuleForm({ ...ruleForm, cgpaScale: e.target.value })}>
                          <option value="4">4</option>
                          <option value="10">10</option>
                          <option value="100">100</option>
                        </select>
                      </label>
                      <label>Maximum backlogs<input type="number" step="1" min="0" max="100" value={ruleForm.maxBacklogs} onChange={(e) => setRuleForm({ ...ruleForm, maxBacklogs: e.target.value })} placeholder="2" /></label>
                      <label>Branches (comma-separated)<input value={ruleForm.branches} onChange={(e) => setRuleForm({ ...ruleForm, branches: e.target.value })} placeholder="CSE, IT, ECE" /></label>
                      <label>Graduation years (comma-separated)<input value={ruleForm.graduationYears} onChange={(e) => setRuleForm({ ...ruleForm, graduationYears: e.target.value })} placeholder="2027" /></label>
                      <label>Qualifications (comma-separated)<input value={ruleForm.qualifications} onChange={(e) => setRuleForm({ ...ruleForm, qualifications: e.target.value })} placeholder="B.Tech, BE, MCA" /></label>
                      <label>Version change note<input maxLength={300} value={ruleForm.note} onChange={(e) => setRuleForm({ ...ruleForm, note: e.target.value })} placeholder="Initial campus cutoff" /></label>
                    </div>
                  </fieldset>
                  <div className="campus-actions-row">
                    <button type="submit" disabled={busy}>Preview rule</button>
                    <button type="button" className="primary" disabled={busy} onClick={saveEligibilityRule}>
                      Save rule version
                    </button>
                  </div>
                </form>

                {(() => {
                  const view = previewData || eligData;
                  return (
                    <div className="elig-results">
                      <h3>{previewData ? "Preview results (unsaved)" : "Current student evaluations"}</h3>
                      <div className="campus-stats">
                        <div className="campus-card"><span className="muted">Eligible</span><strong className="campus-stat-value">{view.counts.eligible}</strong></div>
                        <div className="campus-card"><span className="muted">Ineligible</span><strong className="campus-stat-value">{view.counts.ineligible}</strong></div>
                        <div className="campus-card"><span className="muted">Needs verification</span><strong className="campus-stat-value">{view.counts.needs_verification}</strong></div>
                      </div>
                      <p className="muted">{view.hiddenCount} active student(s) have not opted into sharing profile data.</p>
                      {!view.students.length ? (
                        <p className="muted">No shared student profiles available to evaluate.</p>
                      ) : (
                        <ul className="campus-list">
                          {view.students.map((st) => (
                            <li key={st.membershipId} className="campus-card">
                              <div className="line">
                                <strong>{st.name || st.email}</strong>
                                <EligibilityBadge status={st.status} label={st.statusLabel} />
                              </div>
                              <EligibilityExplanation result={st} title={st.email} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })()}

                {eligData.versions?.length > 0 && (
                  <div className="elig-history">
                    <h3>Rule version history</h3>
                    <ul className="campus-list">
                      {eligData.versions.map((v) => (
                        <li key={v.id} className="campus-list-row">
                          <div>
                            <strong>v{v.version}</strong>
                            {v.note && <span> — {v.note}</span>}
                            <div className="muted">
                              CGPA: {v.rule.minCgpa !== null ? `${v.rule.minCgpa}/${v.rule.cgpaScale}` : "Any"} ·
                              Backlogs: {v.rule.maxBacklogs !== null ? `≤ ${v.rule.maxBacklogs}` : "Any"} ·
                              Branches: {v.rule.branches?.join(", ") || "Any"} ·
                              Years: {v.rule.graduationYears?.join(", ") || "Any"}
                            </div>
                          </div>
                          <time className="muted">{new Date(v.createdAt).toLocaleString("en-IN")}</time>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </article>
            )}
          </>
        )}

        {!loading && institutionId && tab === "students" && studentsData && (
          <>
            <article className="profile-section">
              <h2>Pending student requests</h2>
              {!studentsData.pendingRequests?.length ? (
                <p className="muted">No pending student membership requests.</p>
              ) : (
                <ul className="campus-list">
                  {studentsData.pendingRequests.map((req) => (
                    <li key={req.membershipId} className="campus-list-row">
                      <span><strong>{req.email}</strong> <span className="campus-badge pending">pending</span></span>
                      <span className="campus-actions-row">
                        <button className="primary" type="button" disabled={busy} onClick={() => updateStudentMembership(req.membershipId, "active")}>Approve</button>
                        <button type="button" className="danger" disabled={busy} onClick={() => updateStudentMembership(req.membershipId, "revoked")}>Revoke</button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </article>

            <article className="profile-section">
              <h2>Approved student profiles ({studentsData.approved?.length || 0})</h2>
              <p className="muted">
                {studentsData.activeHiddenCount || 0} active student(s) have not opted into sharing their academic profile.
              </p>
              {!studentsData.approved?.length ? (
                <p className="muted">No students have approved profile sharing yet.</p>
              ) : (
                <div className="campus-table-wrap">
                  <table className="campus-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Email</th>
                        <th>Branch</th>
                        <th>Year</th>
                        <th>CGPA</th>
                        <th>Verified record</th>
                        <th>Skills</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {studentsData.approved.map((s) => (
                        <tr key={s.membershipId}>
                          <td>{s.name || "—"}</td>
                          <td>{s.email}</td>
                          <td>{s.branch || "—"}</td>
                          <td>{s.graduationYear ?? "—"}</td>
                          <td>{s.cgpa !== null ? `${s.cgpa}/${s.cgpaScale}` : "—"}</td>
                          <td>
                            {s.verifiedAcademic ? (
                              <span className="campus-badge source-verified">
                                {s.verifiedAcademic.cgpa !== null ? `${s.verifiedAcademic.cgpa}/${s.verifiedAcademic.cgpaScale ?? "?"}` : "Partial"}
                              </span>
                            ) : (
                              <span className="campus-badge source-self_reported">Unverified</span>
                            )}
                          </td>
                          <td>{s.skills?.join(", ") || "—"}</td>
                          <td>
                            <div className="campus-actions-row">
                              <button type="button" disabled={busy} onClick={() => startVerifyStudent(s)}>
                                {s.verifiedAcademic ? "Update verified" : "Verify"}
                              </button>
                              <button type="button" className="danger" disabled={busy} onClick={() => updateStudentMembership(s.membershipId, "revoked")}>
                                Revoke
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {verifyId && (
                <form className="elig-verify-form" onSubmit={saveVerifiedStudent}>
                  <h3>Save verified academic record</h3>
                  <fieldset disabled={busy}>
                    <div className="profile-grid">
                      <label>Verified CGPA<input type="number" step="0.01" min="0" value={verifyForm.cgpa} onChange={(e) => setVerifyForm({ ...verifyForm, cgpa: e.target.value })} /></label>
                      <label>Scale
                        <select value={verifyForm.cgpaScale} onChange={(e) => setVerifyForm({ ...verifyForm, cgpaScale: e.target.value })}>
                          <option value="4">4</option>
                          <option value="10">10</option>
                          <option value="100">100</option>
                        </select>
                      </label>
                      <label>Verified backlogs<input type="number" step="1" min="0" max="100" value={verifyForm.backlogCount} onChange={(e) => setVerifyForm({ ...verifyForm, backlogCount: e.target.value })} /></label>
                      <label>Verified branch<input maxLength={60} value={verifyForm.branch} onChange={(e) => setVerifyForm({ ...verifyForm, branch: e.target.value })} /></label>
                      <label>Verified graduation year<input type="number" step="1" min="1950" max="2100" value={verifyForm.graduationYear} onChange={(e) => setVerifyForm({ ...verifyForm, graduationYear: e.target.value })} /></label>
                      <label>Verified qualification<input maxLength={60} placeholder="B.Tech" value={verifyForm.qualification} onChange={(e) => setVerifyForm({ ...verifyForm, qualification: e.target.value })} /></label>
                    </div>
                  </fieldset>
                  <div className="campus-actions-row">
                    <button type="submit" className="primary" disabled={busy}>Save verified record</button>
                    <button type="button" onClick={() => setVerifyId(null)}>Cancel</button>
                  </div>
                </form>
              )}
            </article>
          </>
        )}

        {!loading && institutionId && tab === "schedules" && (
          <article className="profile-section">
            <h2>Scheduled drives</h2>
            {!schedules.length ? (
              <p className="muted">No drives have scheduled dates yet.</p>
            ) : (
              <ul className="campus-list">
                {schedules.map((s) => (
                  <li key={s.id} className="campus-list-row">
                    <div>
                      <strong>{s.companyName} — {s.role}</strong>
                      <div className="muted">{new Date(s.scheduleAt).toLocaleString("en-IN")}</div>
                    </div>
                    <span className={"campus-badge " + s.status}>{s.status}</span>
                  </li>
                ))}
              </ul>
            )}
          </article>
        )}

        {!loading && institutionId && tab === "messages" && (
          <DriveChat request={request} isOfficer={true} drives={drives} />
        )}

        {!loading && institutionId && tab === "reports" && reports && (
          <article className="profile-section">
            <div className="line">
              <h2>Aggregate institution &amp; placement report</h2>
              <a className="job-ext-link" href={"/api/officer/placement-report.xlsx?institutionId=" + encodeURIComponent(institutionId)}>
                Download XLSX report
              </a>
            </div>
            <p className="muted">Summary metrics include only approved students and published results. Unique students placed are counted separately from total offers issued.</p>
            {placementReport && (
              <>
                <div className="campus-stats">
                  <div className="campus-card">
                    <span className="muted">Unique students placed</span>
                    <strong className="campus-stat-value">{placementReport.summary.uniqueStudentsPlaced}</strong>
                  </div>
                  <div className="campus-card">
                    <span className="muted">Offers issued (published)</span>
                    <strong className="campus-stat-value">{placementReport.summary.offersIssued}</strong>
                  </div>
                  <div className="campus-card">
                    <span className="muted">Students with 2+ offers</span>
                    <strong className="campus-stat-value">{placementReport.summary.multipleOfferStudents}</strong>
                  </div>
                </div>
                {placementReport.byDrive?.length > 0 && (
                  <div className="campus-table-wrap">
                    <table className="campus-table">
                      <thead>
                        <tr><th>Company</th><th>Role</th><th>Applicants</th><th>Shortlisted</th><th>Offers</th><th>Unique placed</th></tr>
                      </thead>
                      <tbody>
                        {placementReport.byDrive.map((d) => (
                          <tr key={d.driveId}>
                            <td>{d.companyName}</td>
                            <td>{d.role}</td>
                            <td>{d.applicants}</td>
                            <td>{d.shortlisted}</td>
                            <td>{d.offersIssued}</td>
                            <td>{d.uniqueStudentsPlaced}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
            <div className="campus-stats">
              <div className="campus-card">
                <span className="muted">Approved students</span>
                <strong className="campus-stat-value">{reports.students.approvedCount}</strong>
              </div>
              <div className="campus-card">
                <span className="muted">Average CGPA (scale 10, n={reports.students.cgpaSampleSize})</span>
                <strong className="campus-stat-value">{reports.students.averageCgpaScale10 ?? "—"}</strong>
              </div>
              <div className="campus-card">
                <span className="muted">Open / Draft / Closed drives</span>
                <strong className="campus-stat-value">
                  {reports.drives.byStatus.open} / {reports.drives.byStatus.draft} / {reports.drives.byStatus.closed}
                </strong>
              </div>
            </div>
            <h3>Approved students by branch</h3>
            {!Object.keys(reports.students.byBranch).length ? (
              <p className="muted">No approved student data yet.</p>
            ) : (
              <ul>
                {Object.entries(reports.students.byBranch).map(([branch, count]) => (
                  <li key={branch}>{branch}: <strong>{count}</strong></li>
                ))}
              </ul>
            )}
          </article>
        )}
      </main>
    </>
  );
}
