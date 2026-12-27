import { Exports } from "./exports.jsx";
import { BrandLogo } from "./brand-logo.jsx";
import React, { useEffect, useState } from "react";
import { BarChart, Bar, CartesianGrid, XAxis, YAxis, ResponsiveContainer, Tooltip } from "recharts";


const percent = n => n == null ? "Not available" : Number(n.toFixed(1)) + "%";
const share = (n, total) => percent(total ? 100 * n / total : null);

function Distribution({ title, category, rows, fill }) {
  return (
    <article className="profile-section">
      <h2>{title}</h2>
      <div className="analytics-chart" aria-hidden="true">
        <ResponsiveContainer width="100%" height={215}>
          <BarChart data={rows} accessibilityLayer={false} margin={{ top: 12, right: 10, bottom: 5, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--line)" />
            <XAxis dataKey="label" tick={{ fill: "var(--muted)", fontSize: 11 }}
              axisLine={false} tickLine={false} minTickGap={10} />
            <YAxis allowDecimals={false} width={36} tick={{ fill: "var(--muted)", fontSize: 12 }}
              axisLine={false} tickLine={false} />
            <Tooltip cursor={{ fill: "var(--hover)" }}
              contentStyle={{ background: "var(--surface)", borderColor: "var(--line)", borderRadius: 8 }}
              itemStyle={{ color: "var(--text)" }} />
            <Bar dataKey="count" name="Applications" fill={fill} radius={[5, 5, 0, 0]}
              maxBarSize={52} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <details>
        <summary>View {title.toLowerCase()} table</summary>
        <table>
          <caption>{title}</caption>
          <thead><tr><th scope="col">{category}</th><th scope="col">Applications</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.label}>
            <th scope="row">{row.label}</th><td>{row.count}</td>
          </tr>)}</tbody>
        </table>
      </details>
    </article>
  );
}

function Performance({ category, rows }) {
  return (
    <article className="profile-section">
      <h2>{category} performance</h2>
      <div role="region" tabIndex={0} aria-label={category + " performance"} className="analytics-scroll">
        <table>
          <caption>Milestones as a share of applications for each {category.toLowerCase()}</caption>
          <thead><tr>
            {[category, "Applications", "Shortlisted", "Interviews reached", "Offers"].map(label =>
              <th key={label} scope="col">{label}</th>)}
          </tr></thead>
          <tbody>{rows.map(row => <tr key={row.label}>
            <th scope="row">{row.label || "Not recorded"}</th>
            <td>{row.applications}</td>
            {["shortlisted", "interviews", "offers"].map(key => (
              <td key={key}>{row[key]} ({share(row[key], row.applications)})</td>
            ))}
          </tr>)}</tbody>
        </table>
      </div>
    </article>
  );
}

function Results({ data }) {
  const { summary: s, undated, from, to } = data;
  const range = from || to ? (from || "Earliest") + " through " + (to || "latest") : "All applied dates";
  return <>
    <p role="status">{range} &middot; {s.applications} applications. {undated} excluded across all dates because the applied date is missing or invalid.</p>
    {!s.applications ? (
      <article className="profile-section">
        <h2>No applications in this cohort</h2>
        <p>Try another range or enter applied dates in the application editor. Rates and averages are unavailable.</p>
      </article>
    ) : <>
      <div className="analytics-metrics">
        {[
          ["Applications", s.applications, "Applied in this period"],
          ["Ever shortlisted", percent(s.shortlistRate), s.shortlisted + " of " + s.applications],
          ["Interviews reached", percent(s.interviewRate), s.interviews + " of " + s.applications],
          ["Offers reached", percent(s.offerRate), s.offers + " of " + s.applications],
        ].map(([label, value, note]) => (
          <article key={label}><strong>{label}</strong><b>{value}</b><span className="muted">{note}</span></article>
        ))}
      </div>
      <p className="muted">Each application counts once per milestone, including later outcomes. Screening, Interview or Offer counts as shortlisted. An offer alone does not prove an interview.</p>
      {s.missingHistory > 0 && <p className="duplicate-warning">
        Missing or partial history for {s.missingHistory} of {s.applications} applications. Earlier milestones may be undercounted.
      </p>}
      <div className="analytics-grid">
        <Distribution title="Monthly applications" category="Applied month" rows={data.monthly} fill="var(--action)" />
        <Distribution title="Current stage mix" category="Stage" rows={data.stageMix} fill="var(--interview)" />
        <article className="profile-section">
          <h2>Interview records</h2>
          <p className="muted">Latest recorded status for each application that reached interview.</p>
          <dl>
            <div><dt>Scheduled</dt><dd>{s.scheduled}</dd></div>
            <div><dt>Attended</dt><dd>{s.attended}</dd></div>
            <div><dt>Status not recorded</dt><dd>{s.interviews - s.scheduled - s.attended}</dd></div>
          </dl>
        </article>
        <article className="profile-section">
          <h2>Mean time to first response</h2>
          <b>{s.meanDays == null ? "Not available" : Number(s.meanDays.toFixed(1)) + " days"}</b>
          <p className="muted">Based on {s.responses} of {s.applications} applications with a valid first response date. Same-day responses count as zero days.</p>
        </article>
      </div>
      <article className="profile-section">
        <h2>Closed reasons</h2>
        {data.closedReasons.length ? <table>
          <caption>Currently closed applications only</caption>
          <thead><tr><th scope="col">Reason</th><th scope="col">Applications</th></tr></thead>
          <tbody>{data.closedReasons.map(row => <tr key={row.label}>
            <th scope="row">{row.label || "Not recorded"}</th><td>{row.count}</td>
          </tr>)}</tbody>
        </table> : <p className="muted">No applications are currently closed.</p>}
      </article>
      <Performance category="Company" rows={data.companies} />
      <Performance category="Source" rows={data.sources} />
    </>}
  </>;
}

export default function Analytics({ request, close }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState({ path: "analytics" });
  useEffect(() => {
    let active = true;
    setData(null);
    setError("");
    request(query.path).then(result => {
      if (active) setData(result);
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [query]);

  function apply(event) {
    event.preventDefault();
    const params = new URLSearchParams(new FormData(event.currentTarget));
    for (const name of ["from", "to"]) if (!params.get(name)) params.delete(name);
    setQuery({ path: "analytics?" + params });
  }

  return <>
    <header><div className="wrap line"><strong><BrandLogo /></strong></div></header>
    <main className="wrap settings analytics">
      <div className="line settings-title">
        <div><h1>Placement analytics</h1>
          <p className="muted">Choose applications by the date you applied. Both dates are inclusive.</p>
        </div>
      </div>
      <form onSubmit={apply} onReset={() => setQuery({ path: "analytics" })}>
        <label>Applied from<input type="date" name="from" /></label>
        <label>Applied through<input type="date" name="to" /></label>
        <button className="primary">Apply dates</button>
        <button type="reset">All dates</button>
      </form>
      {data && <Exports request={request} path={query.path} count={data.summary.applications} />}
      {error ? <div role="alert">{error}<button onClick={() => setQuery({ ...query })}>Retry</button></div>
        : data ? <Results data={data} /> : <p role="status">Loading analytics...</p>}
    </main>
  </>;
}
