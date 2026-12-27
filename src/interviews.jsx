import { openStatuses } from "../interviewRounds.js";
import { CalendarSync } from "./calendar-sync.jsx";
import { BrandLogo } from "./brand-logo.jsx";
import React, { useEffect, useRef, useState } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGrid from "@fullcalendar/daygrid";
import timeGrid from "@fullcalendar/timegrid";
import list from "@fullcalendar/list";
import luxon from "@fullcalendar/luxon3";
import { DateTime, IANAZone } from "luxon";


const plugins = [dayGrid, timeGrid, list, luxon];
const zones = [...new Set(["UTC", "Asia/Kolkata", ...(Intl.supportedValuesOf?.("timeZone") || [])])];
const format = "yyyy-MM-dd'T'HH:mm";
const label = a => [a.company, a.role, a.requisitionId || a._id.slice(-6)].join(" / ");

function Editor({ item, choices, zone, request, close, saved }) {
  const dialog = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [overlap, setOverlap] = useState(null);
  const [cancel, setCancel] = useState(false);
  const editing = !!item._id;
  const finished = editing && !openStatuses.includes(item.status);
  const original = item.timeZone || zone;
  const start = editing ? DateTime.fromISO(item.start, { zone: original }) :
    DateTime.now().setZone(original).plus({ hours: 1 }).startOf("hour");
  const end = editing ? DateTime.fromISO(item.end, { zone: original }) : start.plus({ hours: 1 });
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);

  async function submit(e) {
    e.preventDefault();
    const action = e.nativeEvent.submitter?.value || overlap;
    const fields = Object.fromEntries(new FormData(e.currentTarget));
    if (item.campusScheduleId) return;
    if (editing) fields.version = item.version;
    if (["Completed", "Missed"].includes(action)) fields.status = action;
    if (overlap) fields.allowOverlap = true;
    setBusy(true);
    setError("");
    try {
      const result = await request("interviews" + (editing ? "/" + item._id : ""),
        cancel ? "PATCH" : editing ? "PUT" : "POST",
        cancel ? { status: "Cancelled", version: item.version } : fields);
      saved(result);
    } catch (err) {
      setOverlap(err.code === "OVERLAP" ? action || "Save" : null);
      setError(err.message);
      setBusy(false);
    }
  }

  return <dialog className="round-editor" ref={dialog} aria-labelledby="round-title"
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={submit} onChange={() => { setOverlap(null); setError(""); }}>
      <h2 id="round-title">{editing ? item.status + " interview" : "New interview"}</h2>
      {item.campusScheduleId && <p>Managed by your placement office.</p>}
      <fieldset disabled={busy || cancel || !!item.campusScheduleId}>
        <label>Application<select name="applicationId" required disabled={editing} defaultValue={item.applicationId || ""}>
          <option value="">Choose an application</option>
          {choices.map(a => <option key={a._id} value={a._id}>{label(a)}</option>)}
        </select></label>
        <label>Round<input name="round" required maxLength={100} defaultValue={item.round} placeholder="Technical round" /></label>
        <label>Time zone<input name="timeZone" required readOnly={finished} list="interview-zones" defaultValue={original} /></label>
        <datalist id="interview-zones">{zones.map(z => <option value={z} key={z} />)}</datalist>
        <div className="profile-grid">
          <label>Start<input name="start" required readOnly={finished} type="datetime-local" defaultValue={start.toFormat(format)} /></label>
          <label>End<input name="end" required readOnly={finished} type="datetime-local" defaultValue={end.toFormat(format)} /></label>
        </div>
        <p className="muted">Both times use the zone above. Changing the zone keeps the clock times you entered.</p>
        <label>Interview mode<input name="mode" maxLength={40} defaultValue={item.mode} placeholder="Online or in person" /></label>
        <label>Location<input name="location" maxLength={300} defaultValue={item.location} /></label>
        <label>Meeting link<input name="meetingLink" type="url" placeholder="https://" maxLength={2048} defaultValue={item.meetingLink} /></label>
        {item.meetingLink && <a href={item.meetingLink} target="_blank" rel="noopener noreferrer">Open saved meeting link</a>}
        <label>Notes<textarea name="notes" maxLength={2000} defaultValue={item.notes} /></label>
        <label>Outcome<input name="outcome" maxLength={500} defaultValue={item.outcome} /></label>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {cancel && <p role="alert">Remove this round from your calendar?</p>}
      <footer>
        {item.campusScheduleId ? <button type="button" onClick={close}>Close</button> : cancel ? <>
          <button type="button" disabled={busy} onClick={() => setCancel(false)}>Keep interview</button>
          <button className="red" disabled={busy} value="Cancelled">Confirm cancellation</button>
        </> : <>
          {editing && !finished && <button type="button" className="danger" disabled={busy} onClick={() => setCancel(true)}>Cancel interview</button>}
          <button type="button" disabled={busy} onClick={close}>Close</button>
          <button className="primary" disabled={busy}>{busy ? "Saving..." : overlap === "Completed" ? "Mark completed anyway" : overlap === "Missed" ? "Mark missed anyway" : overlap ? "Save anyway" : editing ? "Save changes" : "Schedule interview"}</button>
          {editing && !finished && !overlap && <><button disabled={busy} value="Completed">Mark completed</button><button disabled={busy} value="Missed">Mark missed</button></>}
        </>}
      </footer>
    </form>
  </dialog>;
}

export default function Interviews({ request, onSaved, target }) {
  const calendar = useRef(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, refresh] = useState(0);
  const [item, edit] = useState(null);
  const addButton = useRef(null);
  useEffect(() => {
    function incoming(event) {
      if (!item && ["interviews","campus","applications","email-updates"].includes(event.detail))
        refresh(n => n + 1);
    }
    window.addEventListener("shortlane:remote",incoming);
    return () => window.removeEventListener("shortlane:remote",incoming);
  },[item]);
  useEffect(() => {
    let active = true;
    setData(null);
    setError("");
    request(target?.applicationId ? "interviews?choices=1" : "interviews?bootstrap=1").then(result => {
      if (!active) return;
      setData({applications:[],items:[],allChoices:!!result.applications,hasApps:!!result.applications?.length,...result});
      if (!revision && target?.applicationId && result.applications.some(a => a._id === target.applicationId))
        edit({ applicationId:target.applicationId });
    })
      .catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [revision]);

  const zone = data?.timeZone && IANAZone.isValidZone(data.timeZone) ? data.timeZone :
    Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const rangeRequest = useRef(null);
  useEffect(() => () => rangeRequest.current?.abort(), [revision]);
  const events = React.useCallback(async ({start,end}) => {
    rangeRequest.current?.abort();
    const controller = new AbortController();
    rangeRequest.current = controller;
    const items = [], applications = new Map();
    try {
      for (let page=1; ;page++) {
        const params = new URLSearchParams({from:start.toISOString(),to:end.toISOString(),page,limit:100});
        const response = await request("interviews?"+params,"GET",undefined,undefined,controller.signal);
        for (const a of response.applications) applications.set(a._id,a);
        items.push(...response.items);
        if (!response.pagination.hasMore) break;
      }
      if (controller.signal.aborted) return [];
      setData(prev=>prev && ({...prev,items,applications:prev.allChoices ? prev.applications : [...applications.values()]}));
      return items.map(i=>({
        id:i._id,start:i.start,end:i.end,
        title:[applications.get(i.applicationId).company,i.round,i.status,applications.get(i.applicationId).role].join(" / "),
        classNames: !openStatuses.includes(i.status) ? ["attended"] : [],
      }));
    } catch(e) {
      if (!controller.signal.aborted) setError(e.message);
      return [];
    }
  },[request]);

  async function add() {
    try {
      if (!data.allChoices) {
        const {applications} = await request("interviews?choices=1");
        setData(prev=>({...prev,applications,allChoices:true}));
      }
      edit({});
    } catch(e) { setError(e.message); }
  }
  function saved(result) {
    const items = data.items.filter(i => i._id !== result._id);
    if (result.status !== "Cancelled") {
      items.push(result);
      calendar.current.getApi().gotoDate(result.start);
    }
    setData({ ...data, items });
    calendar.current.getApi().refetchEvents();
    onSaved?.();
    setNotice(result.round + " saved as " + result.status + ".");
    edit(null);
    requestAnimationFrame(() => addButton.current?.focus({ preventScroll: true }));
  }

  return <>
    <header><div className="wrap line"><strong><BrandLogo /></strong></div></header>
    <main className="wrap settings interviews">
      <div className="line settings-title">
        <div><h1>Interview calendar</h1><p className="muted">Times shown in {zone}. Select a round to reschedule or record attendance.</p></div>
      </div>
      {error ? <div role="alert">{error} <button onClick={() => refresh(revision+1)}>Retry</button></div>
        : !data ? <p role="status">Loading interviews...</p> : <>
          <div className="line calendar-actions">
            <button ref={addButton} className="primary" disabled={!data.hasApps} onClick={add}>New interview</button>
            <button onClick={() => { setNotice(""); refresh(revision+1); }}>Refresh calendar</button>
          </div>
          <p role="status">{notice} {!data.hasApps ? "Add an application first to schedule a round." :
            ""}</p>
          <CalendarSync request={request} items={data.items} zone={zone} />
          <article className="profile-section">
            <FullCalendar ref={calendar} plugins={plugins} timeZone={zone} events={events}
              initialView={window.matchMedia("(max-width: 650px)").matches ? "listMonth" : "dayGridMonth"}
              headerToolbar={{ left: "prev,next today", center: "title", right: "dayGridMonth,timeGridWeek,timeGridDay,listMonth" }}
              buttonText={{ today: "Today", month: "Month", week: "Week", day: "Day", list: "List" }}
              noEventsText="No interviews this month." height="auto" firstDay={1} nowIndicator
              eventInteractive dayMaxEvents={3} allDaySlot={false}
              eventClick={({ event }) => edit(data.items.find(i => i._id === event.id))} />
          </article>
          {item && <Editor item={item} choices={data.applications} zone={zone} request={request}
            close={() => edit(null)} saved={saved} />}
        </>}
    </main>
  </>;
}
