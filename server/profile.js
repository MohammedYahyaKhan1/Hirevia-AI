const text = (value, max) =>
  typeof value === "string" && value.trim().length > 0 && value.trim().length <= max;

const optionalText = (value, max) =>
  value === null || (typeof value === "string" && value.trim().length <= max);

const list = (value, maxItems, maxLength) =>
  Array.isArray(value) &&
  value.length <= maxItems &&
  value.every(item => typeof item === "string" && item.trim().length > 0 && item.trim().length <= maxLength);

export function validateProfile(body) {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { error: "Enter profile details." };

  const allowed = new Set([
    "name", "college", "branch", "graduationYear", "cgpa", "cgpaScale",
    "backlogCount", "experience", "skills", "targetRoles", "salaryRange",
    "preferredCities", "workMode", "timeZone", "notificationPreferences",
  ]);
  const unknown = Object.keys(body).find(key => !allowed.has(key));
  if (unknown !== undefined) return { error: "Profile field is not editable." };

  const value = {};
  if ("name" in body) {
    if (!text(body.name, 100)) return { error: "Enter a name of at least 1 and no more than 100 characters." };
    value.name = body.name.trim();
  }
  if ("college" in body) {
    if (!optionalText(body.college, 150)) return { error: "College must be 150 characters or fewer." };
    value.college = body.college === null ? null : body.college.trim();
  }
  if ("branch" in body) {
    if (!optionalText(body.branch, 100)) return { error: "Branch must be 100 characters or fewer." };
    value.branch = body.branch === null ? null : body.branch.trim();
  }
  if ("graduationYear" in body) {
    if (body.graduationYear !== null &&
      (!Number.isInteger(body.graduationYear) || body.graduationYear < 1950 || body.graduationYear > 2100))
      return { error: "Enter a valid graduation year." };
    value.graduationYear = body.graduationYear;
  }
  if ("cgpa" in body) {
    if (body.cgpa !== null && (typeof body.cgpa !== "number" || !Number.isFinite(body.cgpa) || body.cgpa < 0))
      return { error: "CGPA must be zero or greater." };
    value.cgpa = body.cgpa;
  }
  if ("cgpaScale" in body) {
    if (![4, 10, 100].includes(body.cgpaScale))
      return { error: "CGPA scale must be 4, 10 or 100." };
    value.cgpaScale = Number(body.cgpaScale);
  }
  if (value.cgpa != null && value.cgpa > (value.cgpaScale ?? 10))
    return { error: "CGPA cannot be greater than its scale." };
  if ("backlogCount" in body) {
    if (!Number.isInteger(body.backlogCount) || body.backlogCount < 0 || body.backlogCount > 100)
      return { error: "Backlog count must be a whole number from 0 to 100." };
    value.backlogCount = body.backlogCount;
  }
  if ("experience" in body) {
    if (!optionalText(body.experience, 2000)) return { error: "Experience must be 2000 characters or fewer." };
    value.experience = body.experience === null ? null : body.experience.trim();
  }
  if ("skills" in body) {
    if (!list(body.skills, 100, 50)) return { error: "Enter up to 100 skills of 50 characters or fewer." };
    value.skills = [...new Set(body.skills.map(item => item.trim()).filter(Boolean))];
  }
  if ("targetRoles" in body) {
    if (!list(body.targetRoles, 50, 100)) return { error: "Enter up to 50 target roles of 100 characters or fewer." };
    value.targetRoles = [...new Set(body.targetRoles.map(item => item.trim()).filter(Boolean))];
  }
  if (body.salaryRange === null) value.salaryRange = null;
  else if ("salaryRange" in body) {
    const range = body.salaryRange;
    if (!range || typeof range !== "object" || Array.isArray(range))
      return { error: "Enter a valid salary range." };
    const keys = Object.keys(range);
    if (keys.some(key => !["min", "max", "currency"].includes(key)))
      return { error: "Salary range field is not editable." };
    if (range.currency !== "INR")
      return { error: "Salary range currency must be INR." };
    if (!Number.isInteger(range.min) || !Number.isInteger(range.max) ||
      range.min < 0 || range.max < 0 || range.max > 100000000 || range.min > range.max)
      return { error: "Enter a valid INR salary range with minimum no greater than maximum." };
    value.salaryRange = { min: range.min, max: range.max, currency: "INR" };
  }
  if ("preferredCities" in body) {
    if (!list(body.preferredCities, 50, 100)) return { error: "Enter up to 50 cities of 100 characters or fewer." };
    value.preferredCities = [...new Set(body.preferredCities.map(item => item.trim()).filter(Boolean))];
  }
  if ("workMode" in body) {
    if (!["remote", "hybrid", "onsite", "any"].includes(body.workMode))
      return { error: "Choose remote, hybrid, onsite or any work mode." };
    value.workMode = body.workMode;
  }
  if ("timeZone" in body) {
    if (!optionalText(body.timeZone, 100)) return { error: "Time zone must be 100 characters or fewer." };
    value.timeZone = body.timeZone?.trim() || null;
    if (value.timeZone) {
      try {
        new Intl.DateTimeFormat("en", { timeZone: value.timeZone });
      } catch {
        return { error: "Enter a valid time zone such as Asia/Kolkata." };
      }
    }
  }
  if ("notificationPreferences" in body) {
    const prefs = body.notificationPreferences;
    if (!prefs || typeof prefs !== "object" || Array.isArray(prefs))
      return { error: "Enter valid notification preferences." };
    const keys = Object.keys(prefs);
    if (keys.some(key => !["email", "jobAlerts", "applicationReminders"].includes(key)))
      return { error: "Notification preference is not editable." };
    if (keys.some(key => typeof prefs[key] !== "boolean"))
      return { error: "Notification preferences must be true or false." };
    value.notificationPreferences = {
      email: prefs.email ?? false,
      jobAlerts: prefs.jobAlerts ?? false,
      applicationReminders: prefs.applicationReminders ?? false,
    };
  }
  return { value };
}
