import React, { useEffect, useState } from "react";

const STATUS_OPTIONS = ["applied", "shortlisted", "in_progress", "selected", "rejected", "waitlisted"];
const OUTCOME_OPTIONS = ["selected", "rejected", "waitlisted", "on_hold"];

export default function OfficerShortlist({ request, drive, close }) {
  const [data, setData] = useState(null);
  const [filters, setFilters] = useState({ status: "", branch: "", minCgpa: "", search: "" });
  const [selected, setSelected] = useState([]);
  const [progressForm, setProgressForm] = useState({ status: "shortlisted", round: drive.rounds?.[0] || "Shortlisted", note: "" });
  const [schedForm, setSchedForm] = useState({ round: drive.rounds?.[0] || "Interview Round 1", start: "", end: "", location: "", meetingLink: "" });
  const [schedPreview, setSchedPreview] = useState(null);
  const [resultForms, setResultForms] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load(nextFilters = filters) {
    setLoading(true);
    setError("");
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(nextFilters)) {
      if (v) params.set(k, v);
    }
    const qs = params.toString();
    try {
      const res = await request("officer/drives/" + drive.id + "/shortlist" + (qs ? "?" + qs : ""));
      setData(res);
      setSelected((prev) => prev.filter((id) => res.items.some((i) => i.id === id)));
      const map = {};
      for (const item of res.items) {
        map[item.id] = {
          outcome: item.result?.outcome || "selected",
          packageInr: item.result?.packageInr ?? drive.packageInr ?? "",
          round: item.result?.round || item.currentRound || "",
          note: item.result?.note || "",
          correctionReason: "",
        };
      }
      setResultForms(map);
    } catch (e) {
      setError(e.message || "Could not load shortlist.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [drive.id]);

  function toggleOne(id) {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function applyProgress(event) {
    event.preventDefault();
    if (!selected.length) return setError("Select at least one applicant first.");
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await request("officer/drives/" + drive.id + "/progress", "POST", {
        driveApplicationIds: selected,
        ...progressForm,
      });
      setNotice(`Progressed ${res.updated.length} applicant(s). ${res.failed.length ? res.failed.length + " failed." : ""}`);
      await load();
    } catch (e) {
      setError(e.message || "Could not progress applicants.");
    } finally {
      setBusy(false);
    }
  }

  async function runSchedule(previewOnly) {
    if (!selected.length) return setError("Select at least one applicant to schedule.");
    if (!schedForm.start || !schedForm.end) return setError("Enter both start and end date/time.");
    setBusy(true);
    setError("");
    setNotice("");
    const payload = {
      round: schedForm.round,
      start: new Date(schedForm.start).toISOString(),
      end: new Date(schedForm.end).toISOString(),
      location: schedForm.location,
      meetingLink: schedForm.meetingLink,
      items: selected.map((id) => ({ driveApplicationId: id })),
    };
    try {
      const path = "officer/drives/" + drive.id + (previewOnly ? "/schedules/preview" : "/schedules/bulk");
      const res = await request(path, "POST", payload);
      if (previewOnly) {
        setSchedPreview(res);
        setNotice(`Preview: ${res.validCount} ready, ${res.conflictCount} conflict(s), ${res.invalidCount} invalid.`);
      } else {
        setSchedPreview(null);
        setNotice(`Scheduled ${res.created.length} slot(s). ${res.failed.length ? res.failed.length + " skipped/failed." : ""}`);
        await load();
      }
    } catch (e) {
      setError(e.message || "Scheduling failed.");
    } finally {
      setBusy(false);
    }
  }

  async function markAttendance(scheduleId, attendance) {
    setBusy(true);
    setError("");
    try {
      await request("officer/schedules/" + scheduleId + "/attendance", "PATCH", { attendance });
      setNotice("Attendance updated.");
      await load();
    } catch (e) {
      setError(e.message || "Could not update attendance.");
    } finally {
      setBusy(false);
    }
  }

  async function saveResult(appId) {
    const form = resultForms[appId];
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("officer/drive-applications/" + appId + "/result", "PUT", {
        ...form,
        packageInr: form.packageInr === "" ? null : Number(form.packageInr),
      });
      setNotice("Result draft / correction saved (unpublished results remain private).");
      await load();
    } catch (e) {
      setError(e.message || "Could not save result.");
    } finally {
      setBusy(false);
    }
  }

  async function publishResult(appId) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await request("officer/drive-applications/" + appId + "/result/publish", "POST");
      setNotice(res.alreadyPublished ? "Result was already published (no duplicate sent)." : "Result published and student notified.");
      await load();
    } catch (e) {
      setError(e.message || "Could not publish result.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="profile-section" aria-label="Shortlist, schedules and results">
      <div className="line">
        <h2>Shortlist, schedules &amp; results — {drive.companyName} ({drive.role})</h2>
        <button type="button" onClick={close}>Close</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      <form className="campus-inline-form" onSubmit={(e) => { e.preventDefault(); load(filters); }}>
        <label>Status
          <select value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
            <option value="">All</option>
            {STATUS_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label>Branch<input placeholder="IT" value={filters.branch} onChange={(e) => setFilters({ ...filters, branch: e.target.value })} /></label>
        <label>Min CGPA (/10)<input type="number" step="0.1" min="0" max="10" value={filters.minCgpa} onChange={(e) => setFilters({ ...filters, minCgpa: e.target.value })} /></label>
        <label>Search<input placeholder="Name or email" value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} /></label>
        <button type="submit" disabled={loading}>Filter</button>
      </form>

      <div className="elig-results">
        <h3>Bulk round progression ({selected.length} selected)</h3>
        <form className="campus-inline-form" onSubmit={applyProgress}>
          <label>Round<input value={progressForm.round} onChange={(e) => setProgressForm({ ...progressForm, round: e.target.value })} /></label>
          <label>Status
            <select value={progressForm.status} onChange={(e) => setProgressForm({ ...progressForm, status: e.target.value })}>
              {STATUS_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label>Note<input maxLength={300} value={progressForm.note} onChange={(e) => setProgressForm({ ...progressForm, note: e.target.value })} /></label>
          <button type="submit" className="primary" disabled={busy || !selected.length}>Progress selected</button>
        </form>
      </div>

      <div className="elig-results">
        <h3>Bulk scheduling with conflict preview</h3>
        <div className="profile-grid">
          <label>Round<input value={schedForm.round} onChange={(e) => setSchedForm({ ...schedForm, round: e.target.value })} /></label>
          <label>Start<input type="datetime-local" value={schedForm.start} onChange={(e) => setSchedForm({ ...schedForm, start: e.target.value })} /></label>
          <label>End<input type="datetime-local" value={schedForm.end} onChange={(e) => setSchedForm({ ...schedForm, end: e.target.value })} /></label>
          <label>Location<input value={schedForm.location} onChange={(e) => setSchedForm({ ...schedForm, location: e.target.value })} /></label>
          <label>Meeting link<input type="url" placeholder="https://" value={schedForm.meetingLink} onChange={(e) => setSchedForm({ ...schedForm, meetingLink: e.target.value })} /></label>
        </div>
        <div className="campus-actions-row">
          <button type="button" disabled={busy || !selected.length} onClick={() => runSchedule(true)}>Preview conflicts</button>
          <button type="button" className="primary" disabled={busy || !selected.length} onClick={() => runSchedule(false)}>Schedule selected</button>
        </div>
        {schedPreview && (
          <p className="muted" role="status">
            Valid: {schedPreview.validCount} · Conflicts: {schedPreview.conflictCount} · Invalid: {schedPreview.invalidCount}
          </p>
        )}
      </div>

      {loading && <p role="status">Loading shortlist...</p>}
      {!loading && data && !data.items.length && <p className="muted">No matching applicants.</p>}
      {!loading && data && data.items.length > 0 && (
        <ul className="campus-list elig-results">
          {data.items.map((item) => {
            const rf = resultForms[item.id] || { outcome: "selected", packageInr: "", round: "", note: "", correctionReason: "" };
            return (
              <li key={item.id} className="campus-card">
                <div className="line">
                  <label className="campus-consent">
                    <input type="checkbox" checked={selected.includes(item.id)} onChange={() => toggleOne(item.id)} />
                    <strong>{item.studentName || item.studentEmail}</strong>
                  </label>
                  <span className="campus-meta">
                    <span className="campus-badge">{item.shortlistStatus}</span>
                    <span className="campus-badge">{item.currentRound}</span>
                  </span>
                </div>
                <p className="muted">
                  {item.studentEmail} · {item.branch || "—"} · CGPA: {item.cgpa !== null ? `${item.cgpa}/${item.cgpaScale ?? "?"}` : "—"}
                </p>

                {item.schedules.length > 0 && (
                  <div className="campus-actions-row">
                    {item.schedules.map((s) => (
                      <div key={s.id} className="campus-badge">
                        {s.round}: {new Date(s.start).toLocaleString("en-IN")} ·{" "}
                        <select
                          aria-label={"Attendance for " + s.round}
                          value={s.attendance}
                          disabled={busy}
                          onChange={(e) => markAttendance(s.id, e.target.value)}
                        >
                          <option value="scheduled">scheduled</option>
                          <option value="present">present</option>
                          <option value="absent">absent</option>
                        </select>
                      </div>
                    ))}
                  </div>
                )}

                <div className="campus-apply-box">
                  <label>Outcome
                    <select
                      value={rf.outcome}
                      onChange={(e) => setResultForms((prev) => ({ ...prev, [item.id]: { ...rf, outcome: e.target.value } }))}
                    >
                      {OUTCOME_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
                    </select>
                  </label>
                  <label>Note
                    <input
                      value={rf.note}
                      placeholder="Optional note"
                      onChange={(e) => setResultForms((prev) => ({ ...prev, [item.id]: { ...rf, note: e.target.value } }))}
                    />
                  </label>
                  {item.result && (
                    <label>Correction reason
                      <input
                        value={rf.correctionReason}
                        placeholder="Why changed"
                        onChange={(e) => setResultForms((prev) => ({ ...prev, [item.id]: { ...rf, correctionReason: e.target.value } }))}
                      />
                    </label>
                  )}
                  <button type="button" disabled={busy} onClick={() => saveResult(item.id)}>
                    {item.result ? "Save correction" : "Save draft result"}
                  </button>
                  {item.result && (
                    <button type="button" className="primary" disabled={busy} onClick={() => publishResult(item.id)}>
                      {item.result.published && !item.result.hasUnpublishedCorrection ? "Published" : item.result.hasUnpublishedCorrection ? "Publish correction" : "Publish result"}
                    </button>
                  )}
                  {item.result && (
                    <span className="muted">
                      {item.result.published ? "Published" : "Draft (private)"} · Corrections: {item.result.correctionCount}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </article>
  );
}
