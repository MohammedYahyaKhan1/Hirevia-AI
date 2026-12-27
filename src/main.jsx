import { BriefcaseBusiness, MessagesSquare, Trophy, Clock3, X, Trash2, Plus, List, Columns3, History, Pencil } from "lucide-react";
import { useDemo, demoDashboard, filterDemo } from "./use-demo.js";
import { BRAND, pageTitle } from "../branding.js";
const CampusStudent = React.lazy(() => import("./campus-student.jsx"));
const CampusOfficer = React.lazy(() => import("./campus-officer.jsx"));
const CampusAdmin = React.lazy(() => import("./campus-admin.jsx"));
const Prep = React.lazy(() => import("./prep.jsx"));
import CodingProgressCard from "./coding-progress.jsx";
const ExtensionSettings = React.lazy(() => import("./extension-settings.jsx"));
const Offers = React.lazy(() => import("./offers.jsx"));
const Companies = React.lazy(() => import("./companies.jsx"));
const Recommendations = React.lazy(() => import("./recommendations.jsx"));
const Jobs = React.lazy(() => import("./jobs.jsx"));
const MockInterviews = React.lazy(() => import("./mock-interviews.jsx"));
const CoverLetters = React.lazy(() => import("./cover-letters.jsx"));
const SkillGap = React.lazy(() => import("./skill-gap.jsx"));
const CareerFeedback = React.lazy(() => import("./career-feedback.jsx"));
const ResumeAnalyzer = React.lazy(() => import("./resume-analyzer.jsx"));
const Documents = React.lazy(() => import("./documents.jsx"));
const EmailUpdates = React.lazy(() => import("./email-updates.jsx"));
import { useNotifications } from "./use-notifications.js";
const Notifications = React.lazy(() => import("./notifications.jsx"));
import { clearClientUserData } from "./pwa.js";
import { PwaStatusBar } from "./pwa-ui.jsx";
const Reminders = React.lazy(() => import("./reminders.jsx"));
import { Exports } from "./exports.jsx";
const Goals = React.lazy(() => import("./goals.jsx"));
import { updateApplication } from "./board.js";
import { useSearch, SearchTools, Pagination } from "./search.jsx";
import { interviewSummary } from "../interviewRounds.js";
import { dashboardLists } from "./dashboard.js";
import { DashboardRows } from "./dashboard-rows.jsx";
import { defaults } from "../search.js";
import { Timeline } from "./timeline.jsx";
const Security = React.lazy(() => import("./security.jsx").then(m=>({default:m.Security})));
import React, { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";

import { stages, limits, validate, dates, interviewStatuses, priorities, closedReasons, isDue } from "../fields.js";
import { Appearance } from "./appearance.jsx";

import { Account } from "./account.jsx";
import { AuthenticatedLayout, AuthenticatedPage } from "./navigation.jsx";
import { ErrorBoundary } from "./error-boundary.jsx";

const Interviews = React.lazy(() => import("./interviews.jsx"));
const Analytics = React.lazy(() => import("./analytics.jsx"));
const Kanban = React.lazy(() => import("./kanban.jsx"));
const PAGE_VIEWS = new Set([
  "applications", "campus", "officer", "admin", "prep", "mockInterviews", "coverLetters",
  "skillGap", "careerFeedback", "analyzer", "documents", "emailUpdates", "notifications", "reminders",
  "interviews", "goals", "analytics", "jobs", "recommendations", "companies", "offers",
  "extension", "security", "settings",
]);

function viewFromLocation() {
  const hashView = new URLSearchParams(location.hash.slice(1)).get("view");
  if (hashView) return PAGE_VIEWS.has(hashView) ? hashView : "notFound";
  if (location.hash === "#board") return "applications";
  const params = new URLSearchParams(location.search);
  if (params.has("calendar")) return "interviews";
  if (params.has("emailUpdates")) return "emailUpdates";
  return "applications";
}

function Settings({ close, request }) {
  const blank = {
    name: "", college: "", branch: "", graduationYear: null, cgpa: null,
    cgpaScale: 10, backlogCount: 0, experience: "", skills: [], targetRoles: [],
    salaryRange: null, preferredCities: [], workMode: "any", timeZone: "",
    notificationPreferences: { email: true, jobAlerts: true, applicationReminders: true },
  };
  const [profile, setProfile] = useState(blank);
  const [verifiedRecords, setVerifiedRecords] = useState([]);
  const [status, setStatus] = useState("Loading...");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  function load() {
    setStatus("Loading...");
    setError("");
    request().then(data => {
      setProfile({ ...blank, ...data.profile });
      setVerifiedRecords(data.verifiedRecords);
      setStatus("");
    }).catch(e => { setError(e.message); setStatus("Failed"); });
  }
  useEffect(load, []);
  const update = (key, value) => setProfile(current => ({ ...current, [key]: value }));
  const split = value => value.split(",").map(item => item.trim()).filter(Boolean);
  async function submit(event) {
    event.preventDefault();
    setError("");
    setSaved("");
    if (profile.salaryRange && (profile.salaryRange.min === "") !== (profile.salaryRange.max === ""))
      return setError("Enter both minimum and maximum salaries, or leave both blank.");
    setStatus("Saving...");
    const payload = {
      ...profile,
      name: profile.name,
      skills: split(event.currentTarget.elements.skills.value),
      targetRoles: split(event.currentTarget.elements.targetRoles.value),
      preferredCities: split(event.currentTarget.elements.preferredCities.value),
      college: profile.college || null,
      branch: profile.branch || null,
      graduationYear: profile.graduationYear === "" ? null : Number(profile.graduationYear) || null,
      cgpa: profile.cgpa === "" ? null : profile.cgpa === null ? null : Number(profile.cgpa),
      cgpaScale: Number(profile.cgpaScale),
      backlogCount: Number(profile.backlogCount),
      experience: profile.experience || null,
      timeZone: profile.timeZone || null,
      salaryRange: profile.salaryRange && profile.salaryRange.min !== "" && profile.salaryRange.max !== ""
        ? { min: Number(profile.salaryRange.min), max: Number(profile.salaryRange.max), currency: "INR" }
        : null,
    };
    try {
      const data = await request("PUT", payload);
      setProfile({ ...blank, ...data.profile });
      setVerifiedRecords(data.verifiedRecords);
      setSaved("Profile saved.");
      setStatus("");
    } catch (e) {
      setError(e.message);
      setStatus("");
    }
  }
  return (
    <main className="wrap settings">
      <div className="line settings-title">
        <div><h1>Profile & preferences</h1><p className="muted">Manage your student profile and job preferences.</p></div>
      </div>
      <Appearance />
      {status && !error && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">{saved}</p>}
      {status === "Failed" && <button onClick={load}>Retry</button>}
      {!["Failed", "Loading..."].includes(status) && (
        <form onSubmit={submit}>
          <fieldset disabled={status === "Saving..."}>
          <article className="profile-section">
            <h2>Personal and academic</h2>
            <p className="muted">Academic details below are self-reported. Verified records are shown separately and cannot be edited here.</p>
            <div className="profile-grid">
              <label>Name *<input required maxLength={100} value={profile.name} onChange={e => update("name", e.target.value)} /></label>
              <label>College<input maxLength={150} value={profile.college || ""} onChange={e => update("college", e.target.value)} /></label>
              <label>Branch<input maxLength={100} value={profile.branch || ""} onChange={e => update("branch", e.target.value)} /></label>
              <label>Graduation year<input type="number" min="1950" max="2100" value={profile.graduationYear ?? ""} onChange={e => update("graduationYear", e.target.value)} /></label>
              <label>CGPA<input type="number" min="0" step="0.01" value={profile.cgpa ?? ""} onChange={e => update("cgpa", e.target.value)} /></label>
              <label>CGPA scale<select value={profile.cgpaScale} onChange={e => update("cgpaScale", e.target.value)}><option value="4">4</option><option value="10">10</option><option value="100">100</option></select></label>
              <label>Backlog count<input type="number" required min="0" max="100" step="1" value={profile.backlogCount} onChange={e => update("backlogCount", e.target.value)} /></label>
              <label>Experience<textarea maxLength={2000} value={profile.experience || ""} onChange={e => update("experience", e.target.value)} /></label>
            </div>
          </article>
          <article className="profile-section">
            <h2>Job preferences</h2>
            <div className="profile-grid">
              <label>Skills<input name="skills" defaultValue={(profile.skills || []).join(", ")} placeholder="React, JavaScript" /></label>
              <label>Target roles<input name="targetRoles" defaultValue={(profile.targetRoles || []).join(", ")} placeholder="Frontend developer, SDE" /></label>
              <label>Preferred cities<input name="preferredCities" defaultValue={(profile.preferredCities || []).join(", ")} placeholder="Bengaluru, Pune" /></label>
              <label>Work mode<select value={profile.workMode} onChange={e => update("workMode", e.target.value)}><option value="any">Any</option><option value="remote">Remote</option><option value="hybrid">Hybrid</option><option value="onsite">On-site</option></select></label>
              <label>Time zone<input maxLength={100} value={profile.timeZone || ""} onChange={e => update("timeZone", e.target.value)} placeholder="Asia/Kolkata" /></label>
              <fieldset className="salary-fields">
                <legend>Salary range (INR/year)</legend>
                <div className="profile-grid">
                  <label>Minimum<input type="number" min="0" max="100000000" step="1" value={profile.salaryRange?.min ?? ""} onChange={e => update("salaryRange", { ...profile.salaryRange, min: e.target.value, max: profile.salaryRange?.max ?? "", currency: "INR" })} /></label>
                  <label>Maximum<input type="number" min="0" max="100000000" step="1" value={profile.salaryRange?.max ?? ""} onChange={e => update("salaryRange", { ...profile.salaryRange, max: e.target.value, min: profile.salaryRange?.min ?? "", currency: "INR" })} /></label>
                </div>
              </fieldset>
            </div>
          </article>
          <article className="profile-section">
            <h2>Notifications</h2>
            <p className="muted">Email and application preferences also apply to the Reminders page. Enable scheduled delivery there.</p>
            <div className="checks">
              {[
                ["email", "Email updates"],
                ["jobAlerts", "Job alerts"],
                ["applicationReminders", "Application reminders"],
              ].map(([key, label]) => (
                <label key={key}><input type="checkbox" checked={profile.notificationPreferences[key]} onChange={e => update("notificationPreferences", { ...profile.notificationPreferences, [key]: e.target.checked })} />{label}</label>
              ))}
            </div>
          </article>
          <article className="profile-section">
            <h2>Verified records</h2>
            {verifiedRecords.length ? <ul>{verifiedRecords.map((record, i) => <li key={i}>{record.label || "Record"}: {String(record.value ?? "Verified")}</li>)}</ul> : <p className="muted">No verified records have been added.</p>}
          </article>
          </fieldset>
          <button className="primary" disabled={status === "Saving..."}>{status === "Saving..." ? "Saving..." : "Save profile"}</button>
        </form>
      )}
    </main>
  );
}

function Editor({ request, authenticated, item, close, save, reload, viewExisting }) {
  const dialog = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stage, setStage] = useState(item.stage || stages[0]);
  const [duplicate, setDuplicate] = useState(null);
  const [checking, setChecking] = useState("");
  const [resumes, setResumes] = useState([]);
  const [resumeDocumentId, setResumeDocumentId] = useState(item.resumeDocumentId ? String(item.resumeDocumentId) : "");
  const attempt = useRef(null);
  const lookup = useRef(0);
  const timer = useRef(null);
  useEffect(() => () => { clearTimeout(timer.current); lookup.current++; }, []);
  useEffect(() => {
    authenticated?.("documents?type=resume")
      .then((data) => setResumes(data?.items || []))
      .catch(() => setResumes([]));
  }, [authenticated]);

  function checkIdentity(event) {
    if (!["company", "role", "jobUrl", "requisitionId"].includes(event.target.name)) return;
    const { company, role, jobUrl, requisitionId } = Object.fromEntries(new FormData(event.currentTarget));
    const number = ++lookup.current;
    clearTimeout(timer.current);
    setDuplicate(null);
    setChecking("");
    if (!company.trim() || !role.trim()) return;
    setChecking("Checking for similar applications...");
    timer.current = setTimeout(async () => {
      try {
        const data = await request("POST", "check-duplicate", {
          company, role, jobUrl, requisitionId, excludeId: item._id,
        });
        if (number !== lookup.current) return;
        setChecking("");
        setDuplicate(data.duplicate);
      } catch (e) {
        if (number === lookup.current)
          setChecking(e.status === 400 ? e.message : "Could not check now. Saving will check again.");
      }
    }, 350);
  }
  const [conflict, setConflict] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [notesText, setNotesText] = useState(item.notes || "");
  async function refresh() {
    setBusy(true);
    try {
      reload(await request("GET", item._id));
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  useEffect(() => {
    dialog.current.showModal();
  }, []);
  async function submit(form, override = false) {
    if (busy || conflict || !form.reportValidity()) return;
    const input = Object.fromEntries(new FormData(form));
    input.tags = (input.tags || "").split(",").map(tag => tag.trim()).filter(Boolean);
    const { error, value } = validate(input);
    if (!confirm && error) return setError(error);
    if (!confirm && duplicate && !override) return;
    value.resumeDocumentId = resumeDocumentId || null;
    clearTimeout(timer.current);
    lookup.current++;
    setChecking("");
    setError("");
    const signature = JSON.stringify(value);
    if (attempt.current?.signature !== signature)
      attempt.current = { signature, key: crypto.randomUUID() };
    if (override) value.saveAnyway = true;
    setBusy(true);
    try {
      const record = confirm
        ? await request("DELETE", item._id, { version: item.version })
        : item._id ? await updateApplication(request, item, value, attempt.current.key)
          : await request("POST", "", value, attempt.current.key);
      save(record, item._id);
    } catch (e) {
      if (e.code === "DUPLICATE") setDuplicate(e.duplicate);
      else {
        if (e.status === 409 && !e.code) setConflict(true);
        setError(e.message);
      }
      setBusy(false);
    }
  }
  return (
    <dialog className="application-editor" aria-labelledby="editor-title"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form onSubmit={event => { event.preventDefault(); submit(event.currentTarget); }} onChange={checkIdentity}>
        <div className="line">
          <h2 id="editor-title">
            {confirm
              ? "Delete application?"
              : item._id
                ? "Edit application"
                : "Add application"}
          </h2>
          <button
            type="button"
            aria-label="Close"
            disabled={busy}
            onClick={close}
          >
            <X />
          </button>
        </div>
        {confirm && (
          <p>
            Remove {item.role} at {item.company}? This cannot be undone.
          </p>
        )}
        <fieldset hidden={confirm} disabled={busy || confirm}>
          <div className="tracking-fields">
            {["company", "role"].map((k) => (
              <label key={k}>
                {k === "role" ? "Job role" : "Company"}
                <input
                  name={k}
                  required
                  maxLength={limits[k]}
                  defaultValue={item[k]}
                />
              </label>
            ))}
            <label>
              Stage
              <select name="stage" value={stage} onChange={e => setStage(e.target.value)}>
                {stages.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            {stage === "Closed" && <label>Closed reason
              <select name="closedReason" defaultValue={item.closedReason || ""}>
                <option value="">Not specified</option>
                {closedReasons.map(reason => <option key={reason}>{reason}</option>)}
              </select>
            </label>}
            <label>Application interview status
              <select name="interviewStatus" defaultValue={item.interviewStatus || ""}>
                <option value="">Not recorded</option>
                {interviewStatuses.map(status => <option key={status}>{status}</option>)}
              </select>
              <small>Update individual rounds in the interview calendar.</small>
            </label>
            <label>Priority
              <select name="priority" defaultValue={item.priority || ""}>
                <option value="">Not specified</option>
                {priorities.map(priority => <option key={priority}>{priority}</option>)}
              </select>
            </label>
            {Object.entries(dates).map(([key, label]) => (
              <label key={key}>{label}
                <input type="date" name={key} defaultValue={item[key] || ""} />
              </label>
            ))}
            <label>Source<input name="source" maxLength={limits.source} defaultValue={item.source} placeholder="Referral, job board..." /></label>
            <label>Requisition ID<input name="requisitionId" maxLength={limits.requisitionId}
              defaultValue={item.requisitionId} placeholder="Optional job reference" /></label>
            <label>Job URL<input name="jobUrl" type="url" maxLength={limits.jobUrl} defaultValue={item.jobUrl} placeholder="https://" /></label>
            {resumes.length > 0 && (
              <label>Submitted resume version
                <select value={resumeDocumentId} onChange={(e) => setResumeDocumentId(e.target.value)}>
                  <option value="">None linked</option>
                  {resumes.map((r) => (
                    <option key={r.id} value={r.id}>{r.label} v{r.version}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {checking && <p className="muted" role="status">{checking}</p>}
          {duplicate && <div className="duplicate-warning">
            <p role="alert"><strong>Possible duplicate</strong>
              {duplicate.company} &middot; {duplicate.role} &middot; {duplicate.stage}
              {duplicate.requisitionId && " (" + duplicate.requisitionId + ")"}
            </p>
            <button type="button" onClick={() => viewExisting(duplicate)}>View existing</button>
          </div>}
          <label>Tags (comma-separated)
            <input name="tags" defaultValue={item.tags?.join(", ")} placeholder="Internship, campus" />
          </label>
          <label>
            Notes
            <textarea
              name="notes"
              maxLength={limits.notes}
              defaultValue={notesText}
              onChange={(e) => setNotesText(e.target.value)}
            />
            <p className="muted" style={{ fontSize: "12px", marginTop: "6px" }}>
              {notesText.length}/{limits.notes} chars
            </p>
          </label>
        </fieldset>
        {error && <p role="alert">{error}</p>}
        {conflict && <button type="button" disabled={busy} onClick={refresh}>
          Discard local edits and reload
        </button>}
        <footer>
          {item._id && !confirm && (
            <button
              type="button"
              disabled={busy}
              className="danger"
              onClick={() => setConfirm(true)}
            >
              <Trash2 size={16} /> Delete
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => (confirm ? setConfirm(false) : close())}
          >
            Cancel
          </button>
          {duplicate && !confirm ? (
            <button type="button" className="primary" disabled={busy || conflict}
              onClick={e => submit(e.currentTarget.form, true)}>
              {busy ? "Saving..." : "Save anyway"}
            </button>
          ) : <button className={confirm ? "red" : "primary"} disabled={busy || conflict}>
            {busy
              ? "Working…"
              : confirm
                ? "Delete permanently"
                : "Save application"}
          </button>}
        </footer>
      </form>
    </dialog>
  );
}

function PageSkeleton() {
  return <main className="wrap settings" role="status" aria-busy="true">
    <p className="muted">Loading workspace...</p>
    <div className="page-skeleton" aria-hidden="true"><span /><span /><span /></div>
  </main>;
}

function App({ user, request, profileRequest, authenticated, busy, error, logout, googleControls }) {
  const [view, setView] = useState(viewFromLocation);
  const [actionTarget, targetAction] = useState(null);
  const navigatePage = (target) => {
    if (!PAGE_VIEWS.has(target)) return;
    const wasBoard = board;
    if (wasBoard) switchView(false);
    const url = new URL(window.location.href);
    if (target === "applications") {
      url.searchParams.delete("calendar");
      url.searchParams.delete("emailUpdates");
    }
    url.hash = target === "applications" ? "" : "view=" + encodeURIComponent(target);
    const nextUrl = url.pathname + url.search + url.hash;
    const currentUrl = location.pathname + location.search + location.hash;
    if (nextUrl !== currentUrl) {
      const method = wasBoard && target === "applications" ? "replaceState" : "pushState";
      history[method](null, "", nextUrl);
    }
    targetAction(null);
    setView(target);
  };
  useEffect(() => {
    const restoreView = () => setView(viewFromLocation());
    window.addEventListener("popstate", restoreView);
    window.addEventListener("hashchange", restoreView);
    return () => {
      window.removeEventListener("popstate", restoreView);
      window.removeEventListener("hashchange", restoreView);
    };
  }, []);
  useEffect(() => {
    const VIEW_TITLES = {
      applications: "Job Applications",
      campus: "Campus Placements",
      officer: "Placement Officer Dashboard",
      admin: "Admin Dashboard",
      prep: "Interview Preparation",
      mockInterviews: "Mock Interviews",
      coverLetters: "Cover Letters",
      skillGap: "Skill Gap & Learning Plan",
      careerFeedback: "AI Career Feedback",
      analyzer: "Resume Analyzer",
      documents: "Documents",
      emailUpdates: "Email Updates",
      notifications: "Notifications",
      reminders: "Reminders",
      interviews: "Interview Calendar",
      goals: "Goals",
      analytics: "Analytics",
      jobs: "Job Listings",
      recommendations: "Recommendations",
      companies: "Companies",
      offers: "Offers",
      extension: "Browser Extension",
      security: "Security",
      settings: "Profile Settings",
      notFound: "Page Not Found",
    };
    document.title = pageTitle(VIEW_TITLES[view] || "Dashboard");
  }, [view]);
  const [campusRoles, setCampusRoles] = useState(() => (user?.role === "student" ? ["student"] : []));
  const refreshCampusRoles = (data) => {
    if (Array.isArray(data?.activeRoles)) {
      setCampusRoles(data.activeRoles);
      if (user?.role !== "student") {
        if (data.activeRoles.includes("admin")) navigatePage("admin");
        else if (data.activeRoles.includes("officer")) navigatePage("officer");
      }
    }
  };
  useEffect(() => {
    if (!user?.emailVerified) return;
    if (user.activeRoles) return refreshCampusRoles(user);
    authenticated("campus/context?rolesOnly=1").then(refreshCampusRoles).catch(() => {});
  }, [user?.id, user?.emailVerified]);
  const canStudent = user?.role === "student";
  const canOfficer = campusRoles.includes("officer");
  const canAdmin = campusRoles.includes("admin");
  const demo = useDemo(authenticated, user.role === "student");
  const [driveId, setDriveId] = useState(null);
  function openDrive(id) {
    setDriveId(id);
    navigatePage("campus");
  }
  const notifications = useNotifications(authenticated, canStudent && Boolean(user?.emailVerified));
  const [timeline, showTimeline] = useState(null);
  async function viewApplication(id) {
    try {
      const record = await request("GET",id);
      navigatePage("applications");
      showTimeline(record);
    } catch (e) { window.alert(e.message); }
  }
  const [editing, setEditing] = useState(null);
  const editSeq = useRef(0);
  async function edit(row) {
    const seq = ++editSeq.current;
    if (!row?._id) return setEditing(row);
    try {
      const full = await request("GET",row._id);
      if (seq === editSeq.current) setEditing(full);
    } catch (e) { if (seq === editSeq.current) window.alert(e.message); }
  }
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = setInterval(tick, 60000);
    window.addEventListener("focus", tick);
    return () => { clearInterval(timer); window.removeEventListener("focus", tick); };
  }, []);
  const today = now.toLocaleDateString("sv-SE");
  const due = r => isDue(r, today);
  const [selected, select] = useState(0);
  const [detailPage, setDetailPage] = useState(1);
  const { path, board, switchView, filters, navigate, change, result, error: listError, reload, hasFilters, dashboard } = useSearch(authenticated, today, view === "applications", selected, detailPage);
  const section = useRef(null);
  const card = board || hasFilters ? 0 : selected;
  const samples = React.useMemo(() => demoDashboard(demo.data, today), [demo.data, today]);
  const { lists, rounds, totals } = React.useMemo(() => {
    if (!dashboard?.items) return {};
    const data = { ...samples, timeZone:dashboard.timeZone };
    const demoRounds = interviewSummary(data.items,data.interviews,now,data.timeZone);
    const lists = dashboardLists(data,now,demoRounds);
    const totals = lists.map((rows,i)=>rows.length + dashboard.counts[i]);
    const counts = { ...dashboard.interviewCounts };
    for (const key of Object.keys(counts)) counts[key] += demoRounds.counts[key];
    const pending = detailPage === 1 ? [...demoRounds.pending] : [];
    const detail = dashboard.detail;
    if (card) {
      if (detail?.section !== card || detail.page !== detailPage) return { totals, rounds:{counts,pending} };
      if (detailPage !== 1) lists[card] = [];
      for (const row of detail.rows) {
        if (card === 1 && !row.start) pending.push(row);
        else lists[card].push(row);
      }
      if (card === 1) lists[1].sort((a,b)=>a.time-b.time);
      if (card === 3) lists[3].sort((a,b)=>a.date.localeCompare(b.date) || (a.time??Infinity)-(b.time??Infinity));
    }
    return {lists,rounds:{counts,pending},totals};
  }, [dashboard,samples,now,card,detailPage]);
  function openCard(index) {
    setDetailPage(1);
    if (board) switchView(false);
    navigate({ ...defaults });
    select(index);
    requestAnimationFrame(() => section.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }
  const dateLabel = now.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const onBoardView = () => {
    if (!board) switchView(true);
    else if (location.hash !== "#board")
      history.pushState(null, "", location.pathname + location.search + "#board");
    setView("applications");
  };
  const shellProps = {
    onNavigate: navigatePage,
    onBoardView,
    user,
    canOfficer,
    canAdmin,
    busy,
    onLogout: () => { clearClientUserData(); logout(); },
    notifications,
    dateLabel,
  };
  const withNavigation = (pageView, page) => (
    <AuthenticatedPage {...shellProps} view={pageView}>
      {demo.toast && pageView !== "campus" && <div className="demo-toast" role="status">{demo.toast}</div>}
      <ErrorBoundary key={pageView}><React.Suspense fallback={<PageSkeleton />}>{page}</React.Suspense></ErrorBoundary>
    </AuthenticatedPage>
  );
  const visible = !result ? [] : board || result.page > 1 ? result.items :
    [...(hasFilters ? filterDemo(samples.items,filters) : samples.items), ...result.items];
  const reset = () => { select(0); navigate({ ...defaults }); };
  function save() {
    edit(null);
    reload();
  }
  const stats = [
    ["Total applications", "All stages", BriefcaseBusiness],
    ["Upcoming Interviews", "Interview", MessagesSquare],
    ["Offers", "Offer", Trophy],
    ["Due now", "Due now", Clock3],
  ];
  if (view === "campus") return withNavigation("campus", (
    <CampusStudent demo={user.role === "student" ? demo : null} driveId={driveId} clearDrive={() => setDriveId(null)}
      dashboard={() => { openCard(0); navigatePage("applications"); }} request={authenticated} close={() => navigatePage("applications")} onUpdated={refreshCampusRoles} />
  ));
  if (view === "officer" && canOfficer) return withNavigation("officer", (
    <CampusOfficer
      request={authenticated}
      user={user}
      logout={() => { clearClientUserData(); logout(); }}
      canStudent={canStudent}
      switchToStudent={() => navigatePage("applications")}
      canAdmin={canAdmin}
      switchToAdmin={() => navigatePage("admin")}
    />
  ));
  if (view === "admin" && canAdmin) return withNavigation("admin", (
    <CampusAdmin
      request={authenticated}
      user={user}
      logout={() => { clearClientUserData(); logout(); }}
      canStudent={canStudent}
      switchToStudent={() => navigatePage("applications")}
      canOfficer={canOfficer}
      switchToOfficer={() => navigatePage("officer")}
    />
  ));
  if (view === "prep") return withNavigation("prep", (
    <Prep request={authenticated} close={() => navigatePage("applications")} />
  ));
  if (view === "extension") return withNavigation("extension", (
    <ExtensionSettings request={authenticated} close={() => navigatePage("applications")} />
  ));
  if (view === "offers") return withNavigation("offers", (
    <Offers target={actionTarget} request={authenticated} close={() => navigatePage("applications")} />
  ));
  if (view === "companies") return withNavigation("companies", (
    <Companies request={authenticated} close={() => navigatePage("applications")} />
  ));
  if (view === "recommendations") return withNavigation("recommendations", (
    <Recommendations
      request={authenticated}
      close={() => navigatePage("applications")}
      onOpenProfile={() => navigatePage("settings")}
    />
  ));
  if (view === "jobs") return withNavigation("jobs", (
    <Jobs request={authenticated} close={() => navigatePage("applications")} onTracked={reload} />
  ));
  if (view === "mockInterviews") return withNavigation("mockInterviews", (
    <MockInterviews request={authenticated} close={() => navigatePage("applications")} />
  ));
  if (view === "coverLetters") return withNavigation("coverLetters", (
    <CoverLetters request={authenticated} close={() => navigatePage("applications")} />
  ));
  if (view === "skillGap") return withNavigation("skillGap", (
    <SkillGap request={authenticated} close={() => navigatePage("applications")} />
  ));
  if (view === "careerFeedback") return withNavigation("careerFeedback", (
    <CareerFeedback request={authenticated} close={() => navigatePage("applications")} />
  ));
  if (view === "analyzer") return withNavigation("analyzer", (
    <ResumeAnalyzer request={authenticated} close={() => navigatePage("applications")} />
  ));
  if (view === "documents") return withNavigation("documents", (
    <Documents request={authenticated} close={() => navigatePage("applications")} />
  ));
  if (view === "emailUpdates") return withNavigation("emailUpdates", (
    <EmailUpdates
      request={authenticated}
      close={() => navigatePage("applications")}
      viewApplication={viewApplication}
      onApplied={reload}
    />
  ));
  if (view === "notifications") return withNavigation("notifications", (
    <Notifications
      state={notifications}
      request={authenticated}
      close={() => navigatePage("applications")}
      navigateTo={(view,id,drive,offer) => {
        if (view === "applications" && id) return viewApplication(id);
        if (view === "campus" && drive) return openDrive(drive);
        navigatePage(view);
        targetAction({ applicationId:id, offerId:offer });
      }}
    />
  ));
  if (view === "reminders") return withNavigation("reminders", <Reminders request={authenticated} close={() => navigatePage("applications")} />);
  if (view === "interviews") return withNavigation("interviews", (
    <React.Suspense fallback={<p role="status">Loading calendar...</p>}>
      <Interviews target={actionTarget} request={authenticated} onSaved={reload} />
    </React.Suspense>
  ));
  if (view === "goals") return withNavigation("goals", <Goals now={now} request={authenticated} close={() => navigatePage("applications")} />);
  if (view === "analytics") return withNavigation("analytics", (
    <React.Suspense fallback={<p role="status">Loading analytics...</p>}>
      <Analytics request={authenticated} close={() => navigatePage("applications")} />
    </React.Suspense>
  ));
  if (view === "security") return withNavigation("security", <Security request={authenticated} close={() => navigatePage("applications")} logout={logout} />);
  if (view === "settings")
    return withNavigation("settings", <Settings request={profileRequest} close={() => navigatePage("applications")} />);
  if (view === "notFound") return withNavigation("notFound", (
    <main className="wrap dashboard-page">
      <h1>Page not found</h1>
      <p className="muted">That page is not part of this workspace.</p>
    </main>
  ));
  return (
    <AuthenticatedLayout {...shellProps} view="applications">
      <div className="app-page dashboard-app-page">
      <PwaStatusBar />
      <main className="wrap dashboard-page">
        {googleControls}
        {error && <p role="alert">{error}</p>}
        <div className="dashboard-welcome">
          <div>
            <p className="dashboard-kicker">Your career workspace · {dateLabel}</p>
            <h1>Welcome back</h1>
            <p className="muted">{BRAND.tagline} Keep your applications and next steps moving.</p>
          </div>
          <div className="dashboard-quick-actions">
            <button type="button" onClick={() => navigatePage("jobs")}>Browse jobs</button>
            <button disabled={!result && !listError} className="primary" onClick={() => edit({})}>
              <Plus size={18} /> Add application
            </button>
          </div>
        </div>
        <h2 className="dashboard-section-title">Application overview</h2>
        {demo.data?.enabled && <p className="muted">Demo active. Sample records appear first. Board, exports and pagination cover personal applications only.
          <button onClick={() => openDrive(null)}>Campus demo</button>
          <button disabled={demo.busy} onClick={() => demo.run("hide", null, "Demo hidden")}>Hide demo</button></p>}
        {demo.toast && <div className="demo-toast" role="status">{demo.toast}</div>}
        <section className="dashboard-stats">
          {stats.map(([title, key, Icon], i) => (
            <button
              key={key}
              className={"metric t" + i}
              aria-pressed={card === i}
              onClick={() => openCard(i)}
            >
              <i>
                <Icon size={21} />
              </i>
              <div>
                {title}
                <b>
                  {totals?.[i] ?? "-"}
                </b>
                {i === 1 && rounds && <small>Today {rounds.counts.today} &middot; Completed {rounds.counts.completed}</small>}
              </div>
            </button>
          ))}
        </section>
        <CodingProgressCard request={authenticated} onOpen={() => navigatePage("prep")} />
        <article ref={section} className="dashboard-results">
          <div className="dashboard-section-heading">
            <div>
              <h2>{["All Applications", "Upcoming Interviews", "Received Offers", "Due Now"][card]}</h2>
              <p className="muted">{[
                "Track your pipeline, follow-ups, and next actions.",
                `Times shown in ${dashboard?.timeZone || "your local time zone"}. Includes interviews in progress.`,
                "Manage offers to record the package, date and acceptance status.",
                "Overdue, due today and upcoming. Clear finished follow-ups in Applications.",
              ][card]}</p>
            </div>
          </div>
          {card !== 0 ? <>
            <div className="view-switch">
              <button onClick={() => openCard(0)}>View All Applications</button>
              {card !== 3 && <button onClick={() => navigatePage(card === 1 ? "interviews" : "offers")}>
                {card === 1 ? "Interview calendar" : "Manage offers"}
              </button>}
            </div>
            {listError ? <center role="alert">{listError} <button onClick={reload}>Retry</button></center>
              : lists ? <>
                {dashboard.detail.total > 25 && <nav className="line pagination"><button disabled={detailPage===1} onClick={()=>setDetailPage(detailPage-1)}>Previous</button>Page {detailPage} of {Math.ceil(dashboard.detail.total/25)}<button disabled={detailPage*25>=dashboard.detail.total} onClick={()=>setDetailPage(detailPage+1)}>Next</button></nav>}
                <DashboardRows navigate={navigatePage} openDrive={openDrive} card={card} rows={lists[card]} edit={edit} />
                {card === 1 && rounds.pending.length > 0 && <>
                  <h3>Awaiting schedule</h3>
                  <DashboardRows openDrive={openDrive} card={card} rows={rounds.pending} edit={edit} />
                </>}
              </>
              : <center role="status">Loading records...</center>}
          </> : <>
          <div className="view-switch" role="group" aria-label="Application view">
            <button aria-pressed={!board} onClick={() => switchView(false)}><List size={17} />List</button>
            <button aria-pressed={board} onClick={() => switchView(true)}><Columns3 size={17} />Board</button>
          </div>
          <SearchTools filters={filters} change={change} reset={reset} />
          {result && <Exports request={authenticated} path={path} count={result.total} />}
          {board ? result && (
            <React.Suspense fallback={<p role="status">Loading board...</p>}>
              <Kanban items={result.items} today={today} request={request}
                edit={edit} timeline={showTimeline} reload={reload} />
            </React.Suspense>
          ) : <>
          <div className="row heads">
            <span>Company</span>
            <span>Job role / Applied</span>
            <span>Stage</span>
            <span>Follow-up</span>
          </div>
          {visible.map((r) => (
            <div className="row" key={r._id}>
              <strong>
                <i className={"t" + (r.company.charCodeAt(0) % 5)}>
                  {r.company.slice(0, 1).toUpperCase()}
                </i>
                {r.company}
              </strong>
              <span>{r.role}<br /><span className="muted">{r.appliedDate ? "Applied " + r.appliedDate : "Date not recorded"}</span></span>
              <span>
                <small className={"t" + stages.indexOf(r.stage)}>
                  {r.stage}
                </small>
                {r.isDemo && <small> Demo</small>}
                {r.offerDecisions && <div>Offer: {r.offerDecisions.join(", ")}</div>}
                {r.campus && <details><summary>Campus: {r.campus.status}</summary>
                  <p>{[r.campus.companyName, r.campus.role, r.campus.location, r.campus.packageInr && "INR " + r.campus.packageInr,
                    r.campus.eligibility, r.campus.eligibilityStatus, r.campus.rounds?.join(" / "),
                    r.campus.deadline && new Date(r.campus.deadline).toLocaleString()].filter(Boolean).join(" | ")}</p></details>}
              </span>
              <span className={due(r) ? "due" : "muted"}>
                {!r.followUp
                  ? "—"
                  : r.followUp === today
                    ? "Due today " + r.followUp
                    : (due(r) ? "Overdue: " : "") + new Date(r.followUp + "T12:00:00").toLocaleDateString(
                        "en-GB",
                        { day: "numeric", month: "short", year: "numeric" },
                      )}
              </span>
              <div className="row-actions">
              {r.demo ? <button onClick={() => openDrive(r.demo)}>Track</button> : <>
              <button aria-label={"Timeline for " + r.company} title="Timeline" onClick={() => showTimeline(r)}>
                <History size={16} />
              </button>
              <button aria-label={"Edit " + r.company} onClick={() => edit(r)}>
                <Pencil size={16} />
              </button></>}
              </div>
            </div>
          ))}
          </>}
          {(!visible.length || listError) && (
            <center>
              {listError ? <>
                <p role="alert">{listError}</p>
                <button onClick={reload}>Retry</button>
              </> : <p role="status">{!result ? "Loading applications..." :
                result.counts.total ? "No matching applications." : "Add your first application to start tracking."}</p>}
              {hasFilters && <button onClick={reset}>Clear filters</button>}
            </center>
          )}
          {!board && result?.total > result?.limit && <Pagination result={result} change={change} />}
          </>}
        </article>
      </main>
      {timeline && <Timeline item={timeline} request={request} user={user} close={() => showTimeline(null)} />}
      {editing && (
        <Editor viewExisting={showTimeline} key={editing.version} reload={record => {
          reload();
          setEditing(record);
        }} request={request} authenticated={authenticated} item={editing} close={() => edit(null)} save={save} />
      )}
      </div>
    </AuthenticatedLayout>
  );
}
createRoot(document.getElementById("root")).render(
  <ErrorBoundary>
    <Account Dashboard={App} />
  </ErrorBoundary>,
);
