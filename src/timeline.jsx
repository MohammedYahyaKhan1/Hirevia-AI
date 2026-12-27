import React, { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

export function Timeline({ item, request, close, user }) {
  const dialog = useRef(null);
  const [record, setRecord] = useState(null);
  const [error, setError] = useState("");
  function load() {
    setError("");
    request("GET", item._id).then(setRecord).catch(e => setError(e.message));
  }
  useEffect(() => {
    dialog.current.showModal();
    load();
  }, []);

  return (
    <dialog className="timeline" ref={dialog} aria-labelledby="timeline-heading" onCancel={close}>
      <div className="line">
        <h2 id="timeline-heading">Application timeline</h2>
        <button aria-label="Close timeline" onClick={close}><X /></button>
      </div>
      {error ? <><p role="alert">{error}</p><button onClick={load}>Retry</button></>
        : !record ? <p role="status">Loading history...</p> : <>
          <h3>{record.company} &middot; {record.role}</h3>
          <p>{record.stage} &middot; Version {record.version}</p>
          <dl>
            {[
              ["Requisition ID", record.requisitionId], ["Source", record.source], ["Priority", record.priority],
              ["Applied", record.appliedDate], ["Deadline", record.deadline],
              ["Interview status", record.interviewStatus], ["First response", record.firstResponseDate], ["Tags", record.tags?.join(", ")],
              ...(record.stage === "Closed" ? [["Closed reason", record.closedReason]] : []),
            ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "Unknown"}</dd></div>)}
          </dl>
          {/^https?:\/\//i.test(record.jobUrl) &&
            <a href={record.jobUrl} target="_blank" rel="noopener noreferrer">Open job posting (new tab)</a>}
          <h3>Stage history</h3>
          {!record.createdAt && <p className="muted">Creation date unknown.</p>}
          {!record.history.length && <p>No stage history recorded yet.</p>}
          <ol>
            {record.history.map((entry, index) => (
              <li key={entry.key || index}>
                <strong>{entry.label || (entry.type === "created" ? "Created in " + entry.to : entry.type === "campusSchedule" ? "Scheduled " + entry.round : entry.outcome || entry.from + " to " + entry.to)}</strong>
                {entry.closedReason && <p>{entry.closedReason}</p>}
                <time dateTime={entry.at}>{entry.at ? new Date(entry.at).toLocaleString() : "Unknown date"}</time>
                <p className="muted">{entry.actorId === user.id ? "You" : entry.actorId || "Unknown actor"} &middot; Version {entry.version}</p>
              </li>
            ))}
          </ol>
        </>}
    </dialog>
  );
}
