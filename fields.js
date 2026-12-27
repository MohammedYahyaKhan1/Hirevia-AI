export const stages = ["Applied", "Screening", "Interview", "Offer", "Closed"];
export const interviewStatuses = ["Scheduled", "Attended", "Cancelled", "Rejected", "Completed"];
export const priorities = ["Low", "Medium", "High"];
export const closedReasons = ["Rejected", "Withdrawn", "Other"];
export const limits = { company: 80, role: 100, notes: 600, source: 100, jobUrl: 2048, requisitionId: 100 };
export const dates = {
  appliedDate: "Applied date", deadline: "Deadline",
  firstResponseDate: "First response date", followUp: "Follow-up date",
  assessmentDate: "Assessment date", offerDeadline: "Offer deadline",
};

export function isDue(item, today) {
  return item.stage !== "Closed" && !!item.followUp && item.followUp <= today;
}

export function validate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return { error: "Expected an application object." };
  const value = {};
  for (const [field, max] of Object.entries(limits)) {
    const raw = input[field] ?? "";
    if (typeof raw !== "string" || raw.trim().length > max)
      return { error: "Invalid " + field + " (maximum " + max + " characters)." };
    value[field] = raw.trim();
    if (!value[field] && ["company", "role"].includes(field))
      return { error: "Please enter a " + field + "." };
  }
  if (value.jobUrl) {
    try {
      const url = new URL(value.jobUrl);
      if (!/^https?:\/\/[^/\s]/i.test(value.jobUrl) || /[\s\\]/.test(value.jobUrl) ||
          url.username || url.password) return { error: "Use an HTTP or HTTPS job URL without credentials." };
    } catch {
      return { error: "Enter a valid job URL." };
    }
  }
  if (!stages.includes(input.stage)) return { error: "Select a valid stage." };
  value.stage = input.stage;
  for (const [key, label] of Object.entries(dates)) {
    const date = input[key] ?? "";
    if (date !== "" && (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date))
      return { error: label + " must be a valid calendar date." };
    value[key] = date;
  }
  if (value.firstResponseDate && value.appliedDate && value.firstResponseDate < value.appliedDate)
    return { error: "First response cannot precede the applied date." };
  value.interviewStatus = input.interviewStatus ?? "";
  if (value.interviewStatus !== "" && !interviewStatuses.includes(value.interviewStatus))
    return { error: "Select a valid interview status." };
  value.priority = input.priority ?? "";
  if (value.priority !== "" && !priorities.includes(value.priority))
    return { error: "Select a valid priority." };
  value.closedReason = input.closedReason ?? "";
  if (value.closedReason !== "" && (value.stage !== "Closed" || !closedReasons.includes(value.closedReason)))
    return { error: "Select a valid reason only for a closed application." };
  const tags = input.tags ?? [];
  if (!Array.isArray(tags) || tags.length > 12 || tags.some(tag =>
      typeof tag !== "string" || !tag.trim() || tag.trim().length > 32 || /[,\r\n]/.test(tag)))
    return { error: "Use up to 12 tags of 1-32 characters each." };
  value.tags = [...new Set(tags.map(tag => tag.trim()))];
  return { value };
}
