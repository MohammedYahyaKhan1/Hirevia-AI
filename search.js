import { dates } from "./fields.js";

export const sortKeys = {
  updatedAt: "Last updated", company: "Company", role: "Job role",
  stage: "Stage", priority: "Priority", ...dates,
};
export const dueOptions = { now: "Due now", upcoming: "Upcoming", none: "No follow-up" };
export const defaults = {
  q: "", stage: "", source: "", tags: "", priority: "", due: "",
  dateField: "appliedDate", from: "", to: "", sort: "updatedAt", order: "desc",
  page: "1", limit: "10",
};

export function readSearch(search) {
  const params = new URLSearchParams(search);
  return Object.fromEntries(Object.entries(defaults).map(([key, fallback]) =>
    [key, params.get(key) || fallback]));
}

export function searchParams(filters) {
  const params = new URLSearchParams();
  for (const [key, fallback] of Object.entries(defaults)) {
    if (filters[key] && filters[key] !== fallback) params.set(key, filters[key]);
  }
  return params;
}

export function metricSearch(metric) {
  if (metric === "Due now") return { ...defaults, due: "now" };
  return { ...defaults, stage: metric === "All stages" ? "" : metric };
}
