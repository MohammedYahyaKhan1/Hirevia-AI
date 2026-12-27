export const openStatuses = ["Scheduled", "Rescheduled", "Pending"];
export const completedStatuses = ["Completed", "Attended"];

export function interviewSummary(items, interviews, now, timeZone) {
  const apps = new Map(items.map(app => [String(app._id), app]));
  const linked = new Set();
  const upcoming = [], pending = [];
  let completed = 0, today = 0;
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: timeZone || undefined });
  const currentDay = day.format(now);
  for (const round of interviews) {
    const app = apps.get(String(round.applicationId));
    if (!app) continue;
    linked.add(app);
    if (completedStatuses.includes(round.status)) completed++;
    if (!openStatuses.includes(round.status)) continue;
    const time = round.start ? new Date(round.start).getTime() : NaN;
    const row = { app, ...round, id: round._id, time, timeZone };
    if (!Number.isFinite(time)) {
      pending.push(row);
      continue;
    }
    // Keep in-progress rounds visible until their exclusive end.
    if (!(new Date(round.end || round.start).getTime() > now.getTime())) continue;
    row.today = day.format(time) === currentDay;
    if (row.today) today++;
    upcoming.push(row);
  }
  // Application-only records predate the calendar. Never infer extra rounds
  // once any linked record exists, including a cancelled round.
  for (const app of items) {
    if (linked.has(app)) continue;
    if (completedStatuses.includes(app.interviewStatus)) completed++;
    else if ((app.stage === "Interview" && !app.interviewStatus) || openStatuses.includes(app.interviewStatus))
      pending.push({ app, id: app._id });
  }
  upcoming.sort((a, b) => a.time - b.time);
  return { upcoming, pending, counts: { upcoming: upcoming.length, today, completed } };
}
