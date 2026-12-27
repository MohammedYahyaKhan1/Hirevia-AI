import { interviewSummary } from "../interviewRounds.js";
﻿function byApplication(records) {
  const groups = new Map();
  for (const record of records) {
    if (!groups.has(String(record.applicationId))) groups.set(String(record.applicationId), []);
    groups.get(String(record.applicationId)).push(record);
  }
  return groups;
}

export function dashboardLists(data, now, summary = interviewSummary(data.items, data.interviews, now, data.timeZone)) {
  const zone = data.timeZone || undefined;
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: zone });
  const clock = new Intl.DateTimeFormat(undefined,{timeZone:zone,hour:"2-digit",minute:"2-digit"});
  const today = day.format(now);
  const letters = byApplication(data.offers);
  const offers = [], due = (data.pending || []).map(row => ({ ...row }));
  for (const app of data.items) {
    const linked = letters.get(String(app._id)) || [];
    const active = !["Closed", "Completed", "Rejected", "Cancelled"].includes(app.stage);
    const task = (date, action, id = action) => {
      if (active && date)
        due.push({ app, date, action, id: app._id + ":" + id, overdue: date < today });
    };
    task(app.followUp, "Follow up");
    if (!app.campusDriveId) task(app.deadline, "Application deadline");
    task(app.assessmentDate, "Complete assessment");
    if (!linked.length)
      task(app.offerDeadline, "Respond to offer");
    if (!linked.length && !app.hasTrackedOffer && app.stage === "Offer") offers.push({ app, id: app._id });
    for (const offer of linked) {
      offers.push({ app, ...offer, id: offer._id });
      if ((!offer.acceptanceStatus || offer.acceptanceStatus === "Pending") && offer.acceptanceDeadline)
        due.push({ app, date: offer.acceptanceDeadline, action: "Respond to offer",
          id: "offer:" + offer._id, view: "offers", overdue: offer.acceptanceDeadline < today });
    }
  }
  for (const drive of data.deadlines || []) {
    const time = Date.parse(drive.deadline);
    const app = { company: drive.companyName, role: drive.role, driveId: drive.isDemo ? null : drive._id };
    due.push({ app, id: "drive:" + drive._id, date: day.format(time), time, view: drive.isDemo ? "notifications" : null, action: drive.isDemo ? "Demo registration" : "Campus registration", overdue: time <= +now });
  }
  for (const round of summary.upcoming)
    due.push({ app: round.app, id: "interview:" + round.id, date: day.format(round.time), time: round.time,
      action: "Interview - " + round.round, view: "interviews", overdue: false });
  for (const row of due) {
    row.category = row.overdue ? "Overdue" : row.date === today ? "Due today" : "Upcoming";
    if (row.time) row.clock = clock.format(row.time);
  }
  due.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? Infinity) - (b.time ?? Infinity));
  return [data.items, summary.upcoming, offers, due];
}
