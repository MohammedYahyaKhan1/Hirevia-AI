import { calendarDate } from "./search.js";

export const defaultTargets = { daily: 1, weekly: 5 };

// Shift calendar labels, never instants in the student's zone.
function shift(date, days) {
  const value = new Date(date);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export async function progress(rows, targets, timeZone, now = new Date(), summaryOnly = false) {
  const local = new Intl.DateTimeFormat("sv-SE", { timeZone });
  const today = local.format(now);
  const monday = shift(today, -((new Date(today).getUTCDay() + 6) % 7));
  const applied = new Map();
  const days = new Map();
  if (!summaryOnly) {
    for (let i = 364; i >= 0; i--) {
      const date = shift(today, -i);
      days.set(date, { date, created: 0, edits: 0 });
    }
  }
  function count(at, kind) {
    if (!(at instanceof Date) || !(at <= now)) return;
    const day = days.get(local.format(at));
    if (day) day[kind]++;
  }

  let weekly = 0;
  for await (const row of rows) {
    const date = row.appliedDate;
    if (typeof date === "string" && calendarDate(date) && date <= today) {
      applied.set(date, (applied.get(date) || 0) + 1);
      if (date >= monday) weekly++;
    }
    if (summaryOnly) continue;
    const history = row.history ?? [];
    count(history.find(event => event.type === "created")?.at ?? row.createdAt, "created");
    for (const event of history) if (event.type === "stageChanged") count(event.at, "edits");
    for (const at of row.editTimes ?? []) count(at, "edits");
  }

  const daily = applied.get(today) || 0;
  const summary = { today, monday, timeZone, targets, daily, weekly,
    dailyRemaining: Math.max(0, targets.daily - daily),
    weeklyRemaining: Math.max(0, targets.weekly - weekly) };
  if (summaryOnly) return summary;

  let last, run = 0, best = 0;
  for (const date of [...applied.keys()].sort()) {
    if (applied.get(date) < targets.daily) continue;
    run = last === shift(date, -1) ? run + 1 : 1;
    best = Math.max(best, run);
    last = date;
  }
  const streak = last === today || last === shift(today, -1) ? run : 0;
  return { ...summary, streak, best, days: [...days.values()] };
}

export function installGoals(app, db) {
  async function report(req, res) {
    const summaryOnly = req.route.path === "/api/goals/summary";
    const timeZone = req.user.profile?.timeZone || req.query.timeZone || "UTC";
    try {
      if (typeof timeZone !== "string") throw new RangeError();
      new Intl.DateTimeFormat("en", { timeZone });
    } catch {
      return res.status(400).json({ error: "Invalid time zone." });
    }
    let targets = req.user.goals ?? defaultTargets;
    if (req.method === "PUT") {
      const { daily, weekly } = req.body ?? {};
      if (!Number.isInteger(daily) || daily < 1 || daily > 100 ||
          !Number.isInteger(weekly) || weekly < 1 || weekly > 700 ||
          Object.keys(req.body).some(key => !Object.hasOwn(defaultTargets, key)))
        return res.status(400).json({ error: "Enter daily (1-100) and weekly (1-700) whole number targets." });
      targets = { daily, weekly };
      const result = await db.users.updateOne(
        { _id: req.ownerId, role: "student", emailVerified: true }, { $set: { goals: targets } });
      if (!result.matchedCount) return res.sendStatus(403);
    }
    const projection = summaryOnly ? { appliedDate: 1 } :
      { appliedDate: 1, createdAt: 1, "history.type": 1, "history.at": 1, editTimes: 1 };
    const rows = db.applications.find({ ownerId: req.ownerId }, { projection });
    res.json(await progress(rows, targets, timeZone, new Date(), summaryOnly));
  }
  app.get("/api/goals/summary", report);
  app.route("/api/goals").get(report).put(report);
}
