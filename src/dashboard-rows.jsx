import React from "react";

const empty = ["", "No upcoming interviews.", "No offers received yet.", "No active reminders or deadlines."];
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

export function DashboardRows({ card, rows, edit, openDrive, navigate }) {
  if (!rows.length) return <center role="status">{empty[card]}</center>;
  return rows.map(row => {
    const { app, id, today, acceptanceStatus } = row;
    const tone = card === 3 ? (row.overdue ? "late" : row.category === "Due today" ? "today" : "") : today ? "today" : "";
    return <div key={id} className={"placement-row " + tone}>
      <div><strong>{row.company || app.company}</strong><div className="muted">{row.role || app.role}</div></div>
      {card === 1 && <>
        <div>{today && <b>Today · </b>}{row.start ? new Date(row.start).toLocaleString(undefined, { timeZone: row.timeZone || undefined, dateStyle: "medium", timeStyle: "short" }) : "Time pending"}</div>
        <div>{[row.round, row.mode].filter(Boolean).join(" · ") || "Round pending"}</div>
      </>}
      {card === 2 && <>
        <div>{row.annualCtc == null ? "Package not recorded" : money.format(row.annualCtc) + " CTC"}
          <div className="muted">{row.acceptanceDeadline && <div>Deadline {row.acceptanceDeadline}</div>}{row.offerDate ? "Received " + row.offerDate : "Date not recorded"}</div></div>
        <div><small className={"decision " + acceptanceStatus}>{acceptanceStatus || "Status unknown"}</small></div>
      </>}
      {card === 3 && <><b>{row.category} · {row.date} {row.clock}</b><div>{row.action}</div></>}
      {app.driveId ? <button onClick={() => openDrive(app.driveId)}>View drive</button> : app.demo ? <button onClick={() => openDrive(app.demo)}>View demo drive</button> : row.view ? <button onClick={() => navigate(row.view)}>Open {row.view}</button> : <button onClick={() => edit(app)}>Edit application</button>}
    </div>;
  });
}
