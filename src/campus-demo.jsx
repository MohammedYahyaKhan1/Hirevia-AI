import React, { useEffect, useRef, useState } from "react";
import { Bookmark, BriefcaseBusiness, Mail, Pause, Play, Star, X } from "lucide-react";
import "./campus-demo.css";

const stamp = date => new Date(date).toLocaleString(undefined, { dateStyle:"medium", timeStyle:"short" });
const day = date => new Date(date).toLocaleDateString("sv-SE");
const pay = d => "₹" + d.lpa + " LPA";
const label = d => d.status || d.phase;
const textMatch = (value, query) => value.toLowerCase().includes(query.trim().toLowerCase());
function deadline(d) {
  if (d.hold) return d.hold;
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate()+1);
  const date = day(d.deadline);
  return d.phase === "Registration open" ? "Closes " + (date === day(Date.now()) ? "today" :
    date === day(tomorrow) ? "tomorrow" : date) + " · " + new Date(d.deadline).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}) : "Closed " + date;
}

function Status({drive:d}) {
  const color = ["Cancelled","Registration closed","Rejected","Withdrawn"].includes(label(d)) ? "bad" :
    ["Selected","Registration open","Offer received"].includes(label(d)) ? "good" : "info";
  return <span className={"demo-pill " + color}>{label(d)}</span>;
}

function Ticker({drives, open}) {
  const [paused,pause] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const entries = drives.filter(d => d.phase === "Registration open" || d.hold || d.status)
    .sort((a,b) => Number(b.canApply) - Number(a.canApply));

  return <aside className={"demo-ticker" + (paused ? " stopped" : "")} aria-label="Live demo announcements">
    <strong><i /> LIVE</strong>
    <div className="demo-window">
      <div className="demo-track" style={{animationDuration: entries.length * 6 + "s"}}>
        {[0,1].map(copy => <div key={copy} aria-hidden={copy === 1 || undefined}>
          {entries.map(d => <button key={d.id} tabIndex={copy ? -1 : 0}
            onMouseDown={e => e.preventDefault()} onFocus={e => {const target = e.currentTarget; requestAnimationFrame(() => target.scrollIntoView({block:"nearest",inline:"nearest"}));}}
            onClick={() => open(d.id)}>{d.company} · {d.role} — {d.status ? d.status : deadline(d)}</button>)}
        </div>)}
      </div>
    </div>
    <button aria-label={paused ? "Resume announcements" : "Pause announcements"} onClick={() => pause(!paused)}>
      {paused ? <Play size={16}/> : <Pause size={16}/>} {paused ? "Resume" : "Pause"}
    </button>
  </aside>;
}

function Modal({close,children}) {
  const ref = useRef();
  useEffect(() => {
    const el = ref.current;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={ref} className="campus-sample demo-modal" aria-label="Campus demo details" onCancel={close}>
    <div className="demo-line"><span className="demo-pill info">Private demo</span>
      <button onClick={close} aria-label="Close details"><X size={18}/></button></div>
    {children}
  </dialog>;
}

function DriveDetails({d,student,run,busy,dashboard,apply,initial,eventTime}) {
  const [section,show] = useState(initial || "Overview");
  const docs = "College ID, current résumé, semester transcripts and graduation certificate. For practice only — do not upload documents.";
  const tabs = ["Overview","Check Eligibility","View Job Description","View Selection Process","View Required Documents"];
  if (d.status) tabs.push("Track Application");
  if (d.status === "Assessment scheduled") tabs.push("View Assessment");
  if (d.status === "Interview scheduled") tabs.push("View Interview Details");
  if (["Selected","Rejected","Shortlisted","Offer received"].includes(d.status)) tabs.push("View Results");
  if (d.status === "Offer received") tabs.push("View Offer");
  if (initial && !tabs.includes(initial)) tabs.push(initial);
  const selected = tabs.includes(section) ? section : "Overview";
  return <>
    <h2>{d.company} · {d.role}</h2>
    <p>{pay(d)} CTC · {d.location} · <Status drive={d}/></p>
    <div className="demo-line">{tabs.map(tab => <button key={tab} aria-pressed={selected === tab} onClick={() => show(tab)}>{tab}</button>)}</div>
    <section className="demo-detail" aria-live="polite">
      {selected === "Overview" && <>
        <p>{d.phase} · Registration deadline {stamp(d.deadline)}</p>
        <p>{d.hold ? "Original drive" : "Drive"} · {stamp(d.start)}</p>
        <p>{d.description}</p><p>Skills · {d.skills}</p>
        <p>{d.min}+ CGPA · {d.branches.join(", ")} · Class of {d.year} · Up to {d.maxBacklogs} backlogs</p>
        <p>{d.process.join(" → ")}</p>
      </>}
      {selected === "Check Eligibility" && <>
        <h3>{d.eligible ? "Eligible" : "Ineligible"} · Demo student</h3>
        <p>CGPA {student.cgpa} / minimum {d.min}</p><p>Branch {student.branch} / {d.branches.join(", ")}</p>
        <p>Graduation {student.year} / required {d.year}</p><p>Backlogs {student.backlogs} / maximum {d.maxBacklogs}</p>
      </>}
      {selected === "View Job Description" && <><p>{d.description}</p><p>Required skills · {d.skills}</p></>}
      {selected === "View Selection Process" && <ol>{d.process.map(step => <li key={step}>{step}</li>)}</ol>}
      {selected === "View Required Documents" && <p>{docs}</p>}
      {selected === "Track Application" && <p>Applied {d.appliedDate} · Current status — {d.status}</p>}
      {selected === "View Assessment" && <p>{stamp(eventTime || d.start)} · Online · 90 minutes · Aptitude and coding. Have your college ID ready.</p>}
      {selected === "View Interview Details" && <p>{stamp(eventTime || d.start)} · Online technical panel · 60 minutes. Prepare your project walkthrough.</p>}
      {selected === "View Results" && <p>{d.company} · {d.role} — {d.status}</p>}
      {selected === "View Offer" && <p>Sample offer dated {d.offerDate} · {d.role} in {d.location} · Annual CTC {pay(d)} · Respond by {d.offerDeadline}.</p>}
    </section>
    <div className="demo-line">
      {!d.status && <button className="primary" disabled={busy || !d.canApply} onClick={() => apply(d)}>{d.canApply ? "Apply Now" : !d.eligible ? "Ineligible" : d.phase}</button>}
      <button disabled={busy} onClick={() => run("save",d.id,d.saved ? "Bookmark removed" : "Drive saved")}>{d.saved ? "Remove Bookmark" : "Save Drive"}</button>
      {d.status && <button onClick={dashboard}>View dashboard</button>}
      {d.next && d.status !== "Selected" && <button disabled={busy} onClick={() => confirm("Withdraw this demo application?") && run("withdraw",d.id)}>Withdraw Application</button>}
      {d.next && <button disabled={busy} onClick={() => run("advance",d.id)}>Simulate · {d.next}</button>}
    </div>
  </>;
}

function Select({name,value,options,change}) {
  return <label>{name}<select value={value} onChange={e => change(e.target.value)}>
    {options.map(opt => <option key={opt}>{opt}</option>)}
  </select></label>;
}

function DriveList({drives,open,apply,run,busy}) {
  const [filters,set] = useState({});
  const {tab="All",query="",salary="Any package",location="All cities",eligibility="Any eligibility",status="All statuses",sort="Nearest deadline"} = filters;
  const field = name => value => set(prev => ({...prev,[name]:value}));
  const list = drives.filter(d => textMatch(d.company + " " + d.role,query) &&
    (salary === "Any package" || d.lpa >= parseFloat(salary)) &&
    (location === "All cities" || location === d.location) &&
    (eligibility === "Any eligibility" || d.eligible === (eligibility === "Eligible")) &&
    (status === "All statuses" || status === d.status || status === d.phase) &&
    (tab === "All" || (tab === "Saved" && d.saved) || (tab === "Applied" && d.status && d.status !== "Withdrawn") ||
    (tab === "Upcoming" && !d.hold && new Date(d.start) > Date.now()) || tab === d.phase))
    .sort((a,b) => sort === "Highest package" ? b.lpa-a.lpa : (a.phase === "Registration open" ? 0 : 1) -
      (b.phase === "Registration open" ? 0 : 1) || new Date(a.deadline)-new Date(b.deadline));
  return <>
    <div className="demo-line">{["All","Saved","Applied","Upcoming","Completed","Registration closed"].map(t =>
      <button key={t} aria-pressed={tab===t} onClick={() => field("tab")(t)}>{t}</button>)}</div>
    <div className="demo-filters">
      <label>Company or role<input type="search" value={query} onChange={e => field("query")(e.target.value)}/></label>
      <Select name="Salary" value={salary} change={field("salary")} options={["Any package","7+ LPA","10+ LPA","15+ LPA"]}/>
      <Select name="Location" value={location} change={field("location")} options={["All cities",...new Set(drives.map(d => d.location))]}/>
      <Select name="Eligibility" value={eligibility} change={field("eligibility")} options={["Any eligibility","Eligible","Ineligible"]}/>
      <Select name="Status" value={status} change={field("status")} options={["All statuses",...new Set(drives.flatMap(d => [d.status,d.phase]).filter(Boolean))]}/>
      <Select name="Sort" value={sort} change={field("sort")} options={["Nearest deadline","Highest package"]}/>
    </div>
    <div className="demo-line"><span className="muted">{list.length} matching drives</span><button onClick={() => set({})}>Clear filters</button></div>
    <div className="demo-grid">{list.map(d => <article key={d.id} className="demo-card">
      <div className="demo-line"><img loading="lazy" decoding="async" className="demo-logo" alt={d.company} src={"/drive-logos/"+d.company.split(" ")[0].toLowerCase()+".svg"}/>
        <button disabled={busy} aria-label={(d.saved ? "Remove bookmark " : "Bookmark ")+d.company+" "+d.role} aria-pressed={d.saved}
          onClick={() => run("save",d.id,d.saved ? "Bookmark removed" : "Drive saved")}><Bookmark size={17} fill={d.saved?"currentColor":"none"}/></button></div>
      <h3>{d.company} <span className="muted">/</span> {d.role}</h3><div>{pay(d)} · {d.location}</div>
      <div className="demo-line"><Status drive={d}/><span className="muted">{d.eligible ? "Eligible" : "Ineligible"}</span></div>
      <div className="muted">{deadline(d)}</div>
      <div className="demo-line"><button className="demo-open" aria-label={"View Details "+d.company+" "+d.role} onClick={() => open(d.id)}>View Details</button>
        {d.status ? <button onClick={() => open(d.id,"Track Application")}>{d.status==="Applied"?"Applied":"Track Application"}</button> :
          d.canApply ? <button className="primary" disabled={busy} onClick={() => apply(d)}>Apply Now</button> :
          <button onClick={() => open(d.id,"Check Eligibility")}>Check Eligibility</button>}
      </div>
    </article>)}</div>
    {!list.length && <p role="status">No drives match these filters.</p>}
  </>;
}

function Inbox({data,open,run,busy}) {
  const [filter,setFilter] = useState("All");
  const [query,search] = useState("");
  const list = data.inbox.filter(m => textMatch([m.sender,m.subject,m.body,data.drives.find(d => d.id === m.driveId)?.company].join(" "),query) &&
    (filter === "Archived" ? m.archived : !m.archived && (filter === "All" || filter === "Unread" && !m.read ||
      filter === "Starred" && m.starred || filter === "Important" && m.important)));
  return <>
    <div className="demo-line"><input type="search" placeholder="Search messages" aria-label="Search messages" value={query} onChange={e => search(e.target.value)}/>
      <button disabled={busy || data.inbox.every(m => m.read)} onClick={() => run("readAll",null,"All messages read")}>Mark All as Read</button></div>
    <div className="demo-line">{["All","Unread","Starred","Important","Archived"].map(t =>
      <button key={t} aria-pressed={filter===t} onClick={() => setFilter(t)}>{t}</button>)}</div>
    {list.map(m => <div className={"demo-mail" + (m.read ? "" : " unread")} key={m.id}>
      <button onClick={() => open(m)} disabled={busy}>
        <strong>{m.read ? "" : "● "}{data.drives.find(d => d.id===m.driveId).company} · {m.subject}</strong>
        <span>{m.sender} · {stamp(m.at)} {m.important && " · Important"}</span>
      </button>
      <button disabled={busy} aria-label={(m.starred?"Unstar ":"Star ")+m.subject}
        onClick={() => run("star",m.id,m.starred?"Star removed":"Message starred")}><Star size={18} fill={m.starred?"currentColor":"none"}/></button>
    </div>)}
    {!list.length && <p role="status">No messages in this view.</p>}
  </>;
}

export default function CampusDemo({demo,driveId,clearDrive,dashboard}) {
  const {data,busy,error,run,refresh,toast} = demo;
  const [mail,setMail] = useState(false);
  const [modal,setModal] = useState(driveId ? {driveId} : null);
  useEffect(() => { if (driveId) clearDrive(); }, [driveId]);
  const close = () => setModal(null);
  const open = (id,section) => setModal({driveId:id,section});
  const m = data?.inbox?.find(m => m.id === modal?.message);
  const d = data?.drives?.find(d => d.id === (m?.driveId || modal?.driveId));
  const unread = data?.inbox?.filter(m => !m.read && !m.archived).length;
  async function apply(drive) {
    if (confirm("Apply for " + drive.role + " at " + drive.company + "? This only saves a demo registration. No information will be sent.") &&
      await run("apply",drive.id)) open(drive.id,"Track Application");
  }
  const feedback = <>{error && <p role="alert">{error} <button onClick={refresh}>Retry</button></p>}
    {toast && <div className="demo-toast" role="status">{toast}</div>}</>;
  return <section className="campus-sample" aria-label="Placement demo">
    <div className="demo-line"><h2>Campus placements</h2><span className="demo-pill info">Private demo</span></div>
    <p className="muted">Fictional recruitment only. No emails, résumé sharing or external submissions.</p>
    {!d && feedback}
    {!data && !error && <div className="demo-skeleton" role="status">Loading demo…</div>}
    {data && !data.enabled && <button className="primary" disabled={busy} onClick={() => run("start",null,"Demo ready")}>Start demo</button>}
    {data?.enabled && <>
      <p>Demo student · {data.student.branch} {data.student.year} · {data.student.cgpa} CGPA · {data.student.backlogs} backlogs</p>
      <div className="demo-line">
        <button aria-pressed={!mail} onClick={() => setMail(false)}><BriefcaseBusiness size={16}/> Drives ({data.drives.length})</button>
        <button aria-pressed={mail} onClick={() => setMail(true)}><Mail size={16}/> Drive Messages ({unread} unread)</button>
        <button onClick={dashboard}>View dashboard</button>
      </div>
      <div className="demo-line">
        {data.hasNew && <button disabled={busy} onClick={() => run("publish")}>Simulate new drive</button>}
        <button disabled={busy} onClick={async () => {
          if (confirm("Reset only your demo applications, messages and bookmarks with fresh dates?") && await run("reset",null,"Demo reset")) {setMail(false); close();}
        }}>Reset Demo Data</button>
        <button disabled={busy} onClick={() => {close(); run("hide",null,"Demo hidden");}}>Hide demo</button>
      </div>
      {mail ? <Inbox data={data} run={run} busy={busy} open={message => {
        setModal({message:message.id});
        if (!message.read) run("read",message.id);
      }}/> : <DriveList drives={data.drives} open={open} apply={apply} run={run} busy={busy}/>}
      <Ticker drives={data.drives} open={open}/>
      {d && <Modal close={close}>
        {feedback}
        {m ? <>
          <h2>{d.company} · {m.subject}</h2>
          <p className="muted">{m.sender} · {stamp(m.at)}</p>
          <p>{m.body}</p>
          <p>{d.role} · {deadline(d)} · {label(d)}</p>
          <div className="demo-line">
            <button onClick={() => open(d.id)}>View Drive</button>
            {m.action === "Apply Now" ? d.canApply && <button disabled={busy} className="primary" onClick={() => apply(d)}>Apply Now</button>
              : m.action !== "View Drive" && <button onClick={() => setModal({driveId:d.id,section:m.action,eventTime:m.eventTime})}>{m.action}</button>}
          </div>
          <div className="demo-line">
            <button disabled={busy} onClick={async () => {if (await run(m.read?"unread":"read",m.id,"Message updated")) close();}}>{m.read?"Mark as Unread":"Mark as Read"}</button>
            <button disabled={busy} onClick={() => run("star",m.id,"Message updated")}>{m.starred?"Unstar":"Star"}</button>
            <button disabled={busy} onClick={async () => {if (await run("archive",m.id,m.archived?"Restored":"Archived")) close();}}>{m.archived?"Unarchive":"Archive"}</button>
            <button disabled={busy} onClick={async () => {if (confirm("Delete this demo message?") && await run("delete",m.id,"Message deleted")) close();}}>Delete</button>
          </div>
        </> : <DriveDetails key={d.id + modal.section} d={d} student={data.student} initial={modal.section} eventTime={modal.eventTime} run={run} busy={busy} dashboard={dashboard} apply={apply}/>}
      </Modal>}
    </>}
  </section>;
}
