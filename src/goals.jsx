import React, { useEffect, useRef, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";


const describe = d => d.date + " | New applications: " + d.created + " | Edits: " + d.edits;
const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const offsets = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 };

function Activity({ days }) {
  const scroll = useRef(null);
  const [cursor, setCursor] = useState(days.length - 1);
  const [hover, setHover] = useState(null);
  const start = (new Date(days[0].date).getUTCDay() + 6) % 7;
  useEffect(() => { scroll.current.scrollLeft = scroll.current.scrollWidth; }, [days]);
  function move(event, i) {
    const next = i + offsets[event.key];
    if (!Number.isInteger(next)) return;
    event.preventDefault();
    setHover(null);
    scroll.current.querySelectorAll("button")[next]?.focus();
  }
  const created = days.reduce((n, d) => n + d.created, 0);
  const edits = days.reduce((n, d) => n + d.edits, 0);
  return <article className="profile-section activity">
    <h2>Activity over the last 365 days</h2>
    <p>{created + edits ? created + " new applications and " + edits + " edits" : "No recorded activity yet."}</p>
    <p className="muted">Activity uses save times, including stage changes. Earlier edits without timestamps are unavailable. Use arrow keys or tap a day for details.</p>
    <div ref={scroll} className="heat-scroll">
      <div className="heat" onMouseLeave={() => setHover(null)}>
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((day, i) =>
          <span key={day} style={{ gridColumn: 1, gridRow: i + 2 }}>{day}</span>)}
        {days.map((day, i) => {
          const column = 2 + Math.floor((i + start) / 7);
          const total = day.created + day.edits;
          return <React.Fragment key={day.date}>
            {day.date.endsWith("-01") && <span style={{ gridColumn: column, gridRow: 1 }}>
              {months[Number(day.date.slice(5,7)) - 1]}</span>}
            <button title={describe(day)} aria-label={describe(day)} tabIndex={cursor === i ? 0 : -1}
              style={{ gridColumn: column, gridRow: 2 + (i + start) % 7 }}
              data-level={Math.min(total, 4)} onMouseEnter={() => setHover(i)}
              onFocus={() => { setHover(null); setCursor(i); }} onClick={() => setCursor(i)}
              onKeyDown={event => move(event, i)} />
          </React.Fragment>;
        })}
      </div>
    </div>
    <p>{describe(days[hover ?? cursor])}</p>
    <div className="heat-key">Events {["0", "1", "2", "3", "4+"].map((n,i) =>
      <span key={n}><i data-level={i} /> {n}</span>)}</div>
    <details><summary>Daily activity table</summary>
      <div tabIndex={0} role="region" aria-label="Daily activity" className="day-table">
        <table><caption>Most recent first</caption>
          <thead><tr><th scope="col">Date</th><th scope="col">New</th><th scope="col">Edits</th></tr></thead>
          <tbody>{[...days].reverse().map(d => <tr key={d.date}>
            <th scope="row">{d.date}</th><td>{d.created}</td><td>{d.edits}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </details>
  </article>;
}

export default function Goals({ now, request, close }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [retry, setRetry] = useState(0);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const path = "goals?timeZone=" + encodeURIComponent(zone);
  const rollover = Boolean(data && new Intl.DateTimeFormat("sv-SE", { timeZone: data.timeZone }).format(now) > data.today);

  useEffect(() => {
    if (data && !rollover) return;
    let active = true;
    setError("");
    request(path).then(result => { if (active) setData(result); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [retry, rollover]);

  async function save(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setError("");
    setMessage("");
    try {
      setData(await request(path, "PUT", { daily: Number(form.get("daily")), weekly: Number(form.get("weekly")) }));
      setMessage("Targets saved.");
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }

  return <>
    <header><div className="wrap line"><strong><BrandLogo /></strong></div></header>
    <main className="wrap settings analytics goals">
      <div className="line settings-title"><h1>Application goals</h1></div>
      {error && <div role="alert">{error} {(!data || rollover) && <button onClick={() => setRetry(retry + 1)}>Retry</button>}</div>}
      {!data ? !error && <p role="status">Loading goals...</p> : <>
        <p className="muted">Based on applied dates through {data.today} in {data.timeZone}. Weeks run Monday to Sunday. Missing dates don't count.</p>
        <div className="analytics-grid">
          {["daily", "weekly"].map(key => <article key={key} className="profile-section">
            <h2>{key === "daily" ? "Today" : "Week of " + data.monday}</h2>
            <b>{data[key]} of {data.targets[key]}</b>
            <progress aria-label={key + " applications"} value={Math.min(data[key], data.targets[key])} max={data.targets[key]} />
            {data[key+"Remaining"] ? data[key+"Remaining"] + " to go" : "Target met"}
          </article>)}
        </div>
        <p><strong>Daily streak &middot; {data.streak} days</strong> &nbsp; Best &middot; {data.best} days</p>
        <p className="muted">Streaks use your current daily target. You have until midnight to keep yours going.</p>
        <form onSubmit={save}>
          <label>Daily target<input name="daily" required type="number" min="1" max="100" disabled={saving} defaultValue={data.targets.daily} /></label>
          <label>Weekly target<input name="weekly" required type="number" min="1" max="700" disabled={saving} defaultValue={data.targets.weekly} /></label>
          <button className="primary" disabled={saving || rollover}>{saving ? "Saving..." : "Save targets"}</button>
          <span role="status">{message}</span>
        </form>
        <Activity days={data.days} />
      </>}
    </main>
  </>;
}
