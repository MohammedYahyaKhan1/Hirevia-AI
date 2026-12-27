import { IANAZone } from "luxon";

const defaults = {
  enabled: false, inApp: true, daily: true, weekly: true,
  leadMinutes: 30, quietStart: "21:00", quietEnd: "08:00",
};

export function preferences(user) {
  const profile = user.profile || {};
  return { ...defaults, ...user.reminders,
    email: profile.notificationPreferences?.email ?? true,
    applicationReminders: profile.notificationPreferences?.applicationReminders ?? true,
    timeZone: profile.timeZone || "UTC" };
}

function validate(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "Enter reminder preferences.";
  const shape = preferences({});
  const keys = Object.keys(shape);
  if (Object.keys(body).some(key => !keys.includes(key)) ||
      keys.some(k => typeof body[k] !== typeof shape[k])) return "Invalid reminder fields.";
  if (!Number.isInteger(body.leadMinutes) || body.leadMinutes < 0 || body.leadMinutes > 10080)
    return "Enter a lead time of 0 to 10080 whole minutes.";
  if (![body.quietStart, body.quietEnd].every(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)))
    return "Enter quiet hours in 24-hour time.";
  if (body.timeZone.length > 100 || /^[+-]/.test(body.timeZone) || !IANAZone.isValidZone(body.timeZone))
    return "Choose an IANA time zone such as Asia/Kolkata.";
  if (body.enabled && !body.email && !body.inApp) return "Choose at least one delivery channel.";
  if (body.enabled && !body.applicationReminders && !body.daily && !body.weekly)
    return "Choose at least one reminder type.";
}

export function installReminders(app, { users, reminderJobs }) {
  const path = "/api/me/reminders";
  app.get(path, async (req, res) => {
    const ownerId = req.ownerId;
    const recent = await reminderJobs.find({ ownerId, $or: [
      { channel: "inApp", state: "sent" }, { state: "failed" },
    ] }, { projection: { text: 1, channel: 1, state: 1, finishedAt: 1 } })
      .sort({ finishedAt: -1 }).limit(30).toArray();
    const upcoming = await reminderJobs.find({ ownerId, state: "pending" },
      { projection: { label: 1, next: 1, channel: 1 } }).sort({ next: 1 }).limit(20).toArray();
    res.json({ settings: preferences(req.user), recent, upcoming });
  });
  app.put(path, async (req, res) => {
    const error = validate(req.body);
    if (error) return res.status(400).json({ error });
    const { timeZone, email, applicationReminders, ...reminders } = req.body;
    const updated = await users.findOneAndUpdate(
      { _id: req.ownerId, role: "student", emailVerified: true },
      { $set: { reminders, "profile.timeZone": timeZone,
        "profile.notificationPreferences.email": email,
        "profile.notificationPreferences.applicationReminders": applicationReminders,
        "notificationSettings.emailEnabled": email } },
      { returnDocument: "after" });
    if (!updated) return res.status(403).json({ error: "Student account required." });
    res.json({ settings: preferences(updated) });
  });
}
