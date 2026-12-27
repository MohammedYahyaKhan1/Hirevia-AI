import React, { useEffect, useState } from "react";
import { BrandLogo } from "./brand-logo.jsx";


const path = "me/reminders";
const zones = [...new Set(["UTC", "Asia/Kolkata", ...(Intl.supportedValuesOf?.("timeZone") || [])])];

function History({ title, jobs, zone }) {
  return <article className="profile-section">
    <h2>{title}</h2>
    {!jobs.length ? <p className="muted">Nothing here yet.</p> :
      <ul>{jobs.map(job => {
        const date = job.finishedAt || job.next;
        return <li key={job._id}>
          <strong>{job.text || job.label}</strong>
          <span className={job.state === "failed" ? "danger" : "muted"}>
            {job.channel === "email" ? "Email" : "In app"} {job.state === "failed" && "delivery failed"} &middot;{" "}
            <time dateTime={date}>{new Date(date).toLocaleString(undefined, { timeZone: zone })}</time>
          </span>
        </li>;
      })}</ul>}
  </article>;
}

export default function Reminders({ request, close }) {
  const [data, setData] = useState(null);
  const [settings, setSettings] = useState(null);
  const [status, setStatus] = useState("Loading reminders...");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function load() {
    setError("");
    setStatus("Loading reminders...");
    try {
      const result = await request(path);
      setData(result);
      setSettings(current => current || result.settings);
    } catch (e) { setError(e.message); }
    finally { setStatus(""); }
  }
  useEffect(() => { load(); }, []);

  async function save(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setStatus("Saving...");
    try {
      const result = await request(path, "PUT", { ...settings, leadMinutes: Number(settings.leadMinutes) });
      setSettings(result.settings);
      setData({ ...data, settings: result.settings });
      setNotice("Preferences saved. Refresh after the next worker scan to see schedule changes.");
    } catch (e) { setError(e.message); }
    finally { setStatus(""); }
  }
  function update(key, value) {
    setNotice("");
    setSettings(previous => ({ ...previous, [key]: value }));
  }
  const check = (key, label) => <label>
    <input type="checkbox" checked={settings[key]} onChange={event => update(key, event.target.checked)} />{label}
  </label>;
  const input = key => ({ required: true, value: settings[key], onChange: e => update(key, e.target.value) });

  return <>
    <header><div className="wrap line"><strong><BrandLogo /></strong></div></header>
    <main className="wrap settings reminders">
      <div className="line settings-title">
        <h1>Reminders</h1>
      </div>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error} {!data && <button onClick={load}>Retry</button>}</p>}
      {data && <>
        <form onSubmit={save}>
          <article className="profile-section">
            <fieldset disabled={!!status}>
              <legend>Reminder preferences</legend>
              <div className="checks">{check("enabled", "Enable reminders")}</div>
              <div className="profile-grid">
                <fieldset className="checks"><legend>Delivery</legend>
                  {check("inApp", "In app")}{check("email", "Email updates")}
                </fieldset>
                <fieldset className="checks"><legend>Send reminders for</legend>
                  {check("applicationReminders", "Applications and interviews")}
                  {check("daily", "Daily target")}{check("weekly", "Weekly summary")}
                </fieldset>
                <label>Time zone<input {...input("timeZone")} list="reminder-zones" maxLength={100} /></label>
                <datalist id="reminder-zones">{zones.map(zone => <option value={zone} key={zone} />)}</datalist>
                <label>Lead time (minutes)<input type="number" min="0" max="10080" {...input("leadMinutes")} /></label>
                <label>Quiet hours start<input type="time" {...input("quietStart")} /></label>
                <label>Quiet hours end<input type="time" {...input("quietEnd")} /></label>
              </div>
              <p className="muted">Lead time applies to interviews and to 09:00 on follow-up, deadline, assessment and offer dates. Daily nudges arrive at 17:00 if your goal is unmet. Monday summaries cover the previous week.</p>
              <p className="muted">Quiet hours defer delivery until they end. Expired events are skipped. Set both times equal to disable quiet hours. Time zone, email and application preferences are shared with Profile settings.</p>
              <button className="primary">Save reminders</button>
              {notice && <p role="status">{notice}</p>}
            </fieldset>
          </article>
        </form>
        <div className="line"><h2>Activity</h2><button disabled={!!status} onClick={load}>Refresh activity</button></div>
        <p className="muted">Times shown in {data.settings.timeZone}. The reminder worker checks for changes every 30 seconds.</p>
        <div className="analytics-grid">
          <History title="Inbox and failed deliveries" jobs={data.recent} zone={data.settings.timeZone} />
          <History title="Upcoming" jobs={data.upcoming} zone={data.settings.timeZone} />
        </div>
      </>}
    </main>
  </>;
}
