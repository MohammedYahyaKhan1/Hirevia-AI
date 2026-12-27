import React, { useEffect, useRef, useState } from "react";
import { Star, Trash2, X } from "lucide-react";

const targets = {
  interviews:"View Interview", campus:"View Drive", offers:"View Offer", applications:"View Application",
  emailUpdates:"View Email", reminders:"View Reminders", goals:"View Goals", settings:"Complete Profile",
  analytics:"View Analytics", prep:"Start Practice"
};

function destination(item) {
  const view = item.link?.split("#view=")[1];
  if (Object.hasOwn(targets,view)) return view;
  if (item.link?.startsWith("/?calendar") || item.category === "interviews") return "interviews";
  return ["reminders","goals"].includes(item.category) ? item.category : "applications";
}

function age(date,now) {
  const minutes=Math.max(0,Math.floor((now-new Date(date))/60000));
  if (!minutes) return "Just now";
  const [value,unit]=minutes<60 ? [minutes,"minute"] : minutes<1440 ? [Math.floor(minutes/60),"hour"] : [Math.floor(minutes/1440),"day"];
  return value+" "+unit+(value===1?"":"s")+" ago";
}

function Sample({record}) {
  if (record.applications) return record.applications.map(a => <Sample record={a} key={a.company}/>);
  return <dl className="inbox-record">{Object.entries(record).map(([key,value]) =>
    <div key={key}><dt>{key}</dt><dd>{["deadline","scheduled","applied"].includes(key) && value.includes("T") ?
      new Date(value).toLocaleString() : value}</dd></div>)}</dl>;
}

function Details({item,state,close,navigateTo}) {
  const ref=useRef(null);
  const [show,setShow]=useState(false);
  const [applying,setApplying]=useState(false);
  const view=destination(item);
  useEffect(()=>{
    const dialog=ref.current;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  const expired=item.sample?.status==="Open" && new Date(item.sample.deadline)<=new Date();
  async function apply() {
    if (!confirm("Register for this fictional drive? No information will be sent.")) return;
    setApplying(true);
    if (await state.update(item.id,"apply")) setShow(true);
    setApplying(false);
  }
  return <dialog className="inbox-details" ref={ref} onCancel={close} aria-labelledby="inbox-title">
    <div className="line"><span className="notif-cat">{item.demo ? "Demo · Fictional records" : "Notification"}</span>
      <button onClick={close} aria-label="Close notification"><X size={17}/></button></div>
    <h2 id="inbox-title">{item.title}</h2>
    <time className="muted">{new Date(item.createdAt).toLocaleString()}</time>
    <p>{item.body}</p>
    {state.error && <p role="alert">{state.error}</p>}
    {item.sample ? <>
      {(show || item.sample.status==="Open" || item.applicationId) && <Sample record={item.sample}/>}
      {item.applicationId ? <button className="primary" onClick={()=>{close();navigateTo("applications",item.applicationId);}}>Track Application</button> :
        item.sample.status==="Open" ? <button className="primary" disabled={expired||applying} onClick={apply}>{expired?"Registration closed":"Apply Now"}</button> :
        <button className="primary" aria-expanded={show} onClick={()=>setShow(!show)}>{show?"Hide details":item.action}</button>}
    </> : <button className="primary" onClick={()=>{close();navigateTo(view,view==="interviews" ? null : item.applicationId,item.driveId,item.offerId);}}>{item.action || targets[view]}</button>}
    {item.offerId && item.decision==="Pending" && <button disabled={applying} onClick={async()=>{
      if (!confirm("Record this offer as accepted? This does not contact the employer.")) return;
      setApplying(true);
      await state.update(item.id,"accept");
      setApplying(false);
    }}>Accept offer</button>}
    {item.decision && <p>Offer status: {item.decision}</p>}
    {item.offerId && <button onClick={()=>{close();navigateTo("offers",item.applicationId,null,item.offerId);}}>Review offer decision</button>}
    {item.driveId && item.applicationId && <button onClick={()=>{close();navigateTo("applications",item.applicationId);}}>Track Application</button>}
    {item.driveId && !item.applicationId && <button onClick={()=>{close();navigateTo("campus",null,item.driveId);}}>Register</button>}
    {(item.driveId || item.sample?.status==="Open") && !item.starred && <button onClick={()=>state.update(item.id,"save")}>Save opportunity to Starred</button>}
    {item.applicationId && !item.demo && view==="applications" && <button onClick={()=>{close();navigateTo("interviews",item.applicationId);}}>Schedule interview</button>}
    <div className="notif-actions-row">
      {!item.archived && <button onClick={async()=>{if(await state.update(item.id,"dismiss")) close();}}>Dismiss</button>}
      <button onClick={()=>{if (item.readAt) state.update(item.id,"unread"); else state.markRead(item.id);close();}}>{item.readAt?"Mark as Unread":"Mark as Read"}</button>
      <button onClick={()=>state.update(item.id,item.starred?"unstar":"star")}>{item.starred?"Unstar":"Star"}</button>
      <button onClick={()=>{state.update(item.id,item.archived?"restore":"archive");close();}}>{item.archived?"Restore":"Archive"}</button>
      <button onClick={()=>{if(confirm("Delete this notification?")){state.remove(item.id);close();}}}>Delete</button>
    </div>
  </dialog>;
}

export default function Inbox({state,navigateTo,categories}) {
  const [filter,setFilter]=useState("All");
  const [category,setCategory]=useState("");
  const [query,setQuery]=useState("");
  const [now,setNow]=useState(()=>new Date());
  const [loadingOlder,setLoadingOlder]=useState(false);
  useEffect(()=>{
    const id=setInterval(()=>setNow(new Date()),30000);
    return ()=>clearInterval(id);
  },[]);
  useEffect(()=>()=>state.setPreview(null),[]);
  const selected=state.items.find(item=>item.id===state.preview);
  function open(item) {
    state.setPreview(item.id);
    if (!item.readAt) state.markRead(item.id);
  }
  const visible=state.items.filter(n=>
    (filter==="Archived" ? n.archived : !n.archived) &&
    (filter!=="Unread" || !n.readAt) && (filter!=="Important" || n.important) &&
    (filter!=="Starred" || n.starred) && (!category || n.category===category) &&
    [n.title,n.body,n.action,n.demo?"demo":"",categories[n.category]?.label].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  ).sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt));
  const yesterday=new Date(now);
  yesterday.setDate(now.getDate()-1);
  const groups={Today:[],Yesterday:[],Earlier:[]};
  for (const n of visible) {
    const date=new Date(n.createdAt).toDateString();
    groups[date===now.toDateString()?"Today":date===yesterday.toDateString()?"Yesterday":"Earlier"].push(n);
  }
  useEffect(()=>{
    const timer=setTimeout(()=>{
      const params={view:filter};
      if(category) params.category=category;
      if(query.trim()) params.q=query.trim();
      state.searchInbox(params);
    },query ? 240 : 0);
    return ()=>clearTimeout(timer);
  },[state.searchInbox,filter,category,query]);

  return <article className="profile-section notif-inbox">
    <div className="notif-toolbar line">
      <input type="search" aria-label="Search notifications" maxLength={100} placeholder="Search notifications" value={query} onChange={e=>setQuery(e.target.value)}/>
      <select aria-label="Filter by category" value={category} onChange={e=>setCategory(e.target.value)}>
        <option value="">All categories</option>
        {Object.entries(categories).map(([key,c])=><option key={key} value={key}>{c.label}</option>)}
      </select>
      <div className="notif-actions-row">{["All","Unread","Important","Starred","Archived"].map(f=>
        <button key={f} aria-pressed={f===filter} onClick={()=>setFilter(f)}>{f}</button>)}</div>
    </div>
    <div className="notif-actions-row">
      <button disabled={!state.unreadCount} onClick={state.markAllRead}>Mark All as Read</button>
      <button disabled={state.loading} onClick={state.refresh}>Refresh</button>
      {state.demoEnabled && <>
        <button disabled={state.loading} onClick={()=>state.seed(false)}>Load Demo Notifications</button>
        <button disabled={state.loading} onClick={()=>{if(confirm("Replace only your demo notifications and their sample records?")) state.seed(true);}}>Reset Demo Notifications</button>
      </>}
    </div>
    {state.error && <p role="alert">{state.error}</p>}
    {state.loading || loadingOlder ? <p role="status">Loading notifications…</p> :
      !visible.length && <p className="muted notif-empty">{query || category ? "No matching notifications. Try another search or category." :
        filter==="Unread"?"You're all caught up.":filter==="All"?"Your inbox is empty. New placement updates will appear here.":"No "+filter.toLowerCase()+" notifications."}</p>}
    {Object.entries(groups).map(([name,rows])=>rows.length>0 && <div key={name}>
      <h3>{name}</h3>
      <ul className="notif-list">{rows.map(item=><li key={item.id} className={"notif-item "+(item.readAt?"read":"unread")}>
        <button className="notif-item-main" onClick={()=>open(item)}>
          <span className="notif-item-meta">
            {item.demo && <span className="notif-cat">Demo</span>}
            {item.important && <span className="notif-cat">Important</span>}
            {!item.readAt && <span className="notif-dot">Unread</span>}
            <span>{categories[item.category]?.label}</span>
            <time dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString()}>{age(item.createdAt,now)}</time>
          </span>
          <strong>{item.title}</strong><span>{item.body}</span>
          <span className="inbox-action">{item.action || targets[destination(item)]}</span>
        </button>
        <div className="notif-item-actions">
          <button aria-label={(item.starred?"Unstar ":"Star ")+item.title} aria-pressed={item.starred}
            onClick={()=>state.update(item.id,item.starred?"unstar":"star")}><Star size={16} fill={item.starred?"currentColor":"none"}/></button>
          <button onClick={()=>item.readAt?state.update(item.id,"unread"):state.markRead(item.id)}>{item.readAt?"Mark as Unread":"Mark as Read"}</button>
          <button onClick={()=>state.update(item.id,item.archived?"restore":"archive")}>{item.archived?"Restore":"Archive"}</button>
          <button aria-label={"Delete "+item.title} onClick={()=>confirm("Delete this notification?") && state.remove(item.id)}><Trash2 size={16}/></button>
        </div>
      </li>)}</ul>
    </div>)}
    {state.hasMore && !loadingOlder && <button onClick={()=>{setLoadingOlder(true);state.loadMore().finally(()=>setLoadingOlder(false));}}>Load older notifications</button>}
    {selected && <Details key={selected.id} item={selected} state={state} close={()=>state.setPreview(null)} navigateTo={navigateTo}/>}
  </article>;
}
