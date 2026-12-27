import { createHash } from "node:crypto";
import { canonicalJobUrl } from "./duplicates.js";
import { labelForSkill, normalizeSkill } from "./skillGap.js";

const VALID_WORK_MODES = new Set(["remote", "hybrid", "onsite", "any"]);

const normalizeText = (v) => String(v || "").normalize("NFKC").trim().replace(/\s+/g, " ");

function safeHttpUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const url = new URL(raw.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "";
    return canonicalJobUrl(url.href);
  } catch {
    return "";
  }
}

export function normalizeSalary(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const min = Number(raw.min);
  const max = Number(raw.max);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max < 0 || min > max || max > 100000000) {
    return null;
  }
  return { min: Math.round(min), max: Math.round(max), currency: "INR" };
}

export function normalizeListing(raw, fallbackSource = "local-fixture") {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const company = normalizeText(raw.company).slice(0, 80);
  const role = normalizeText(raw.role).slice(0, 100);
  if (!company || !role) return null;

  const sourceName = normalizeText(raw.sourceName || fallbackSource).slice(0, 60) || "feed";
  const externalId = normalizeText(raw.externalId || raw.id || "").slice(0, 100);
  const location = normalizeText(raw.location).slice(0, 100);
  const rawMode = String(raw.workMode || "any").toLowerCase().trim();
  const workMode = VALID_WORK_MODES.has(rawMode) ? rawMode : "any";
  const eligibility = normalizeText(raw.eligibility).slice(0, 300);
  const description = normalizeText(raw.description).slice(0, 4000);
  const sourceUrl = safeHttpUrl(raw.sourceUrl || raw.url || "");
  const salary = normalizeSalary(raw.salary);

  const skillSet = new Set();
  if (Array.isArray(raw.skills)) {
    for (const s of raw.skills) {
      const norm = normalizeSkill(String(s || ""));
      if (norm) skillSet.add(norm);
    }
  }
  const skills = [...skillSet].sort().slice(0, 30);
  const skillLabels = skills.map(labelForSkill);

  let expiresAt = null;
  if (raw.expiresAt) {
    const d = new Date(raw.expiresAt);
    if (!Number.isNaN(+d)) expiresAt = d;
  }

  const keyParts = externalId
    ? ["id", sourceName.toLowerCase(), externalId.toLowerCase()]
    : sourceUrl
      ? ["url", sourceUrl]
      : ["tuple", company.toLowerCase(), role.toLowerCase(), location.toLowerCase()];
  const dedupeKey = createHash("sha256").update(JSON.stringify(keyParts)).digest("hex");

  return {
    dedupeKey,
    externalId,
    sourceName,
    company,
    role,
    skills,
    skillLabels,
    location,
    workMode,
    salary,
    eligibility,
    sourceUrl,
    description,
    expiresAt,
  };
}

export const FICTIONAL_LOCAL_FIXTURES = [
  {
    externalId: "SL-FIX-101",
    sourceName: "Hirevia AI Campus Demo",
    company: "Nimbus Cloud",
    role: "Frontend Developer Intern",
    skills: ["React.js", "JavaScript", "HTML", "CSS", "Git"],
    location: "Bengaluru",
    workMode: "hybrid",
    salary: { min: 450000, max: 650000, currency: "INR" },
    eligibility: "Final-year B.Tech / BCA students, CGPA 7.0+",
    sourceUrl: "https://careers.nimbus.example/jobs/101",
    description: "Build accessible placement dashboard interfaces using React and modern CSS.",
    expiresAt: "2028-06-30T23:59:59Z",
  },
  {
    externalId: "SL-FIX-102",
    sourceName: "Hirevia AI Campus Demo",
    company: "Kestrel Data",
    role: "Backend Engineer (Node.js)",
    skills: ["NodeJS", "Express", "MongoDB", "REST", "Docker"],
    location: "Pune",
    workMode: "remote",
    salary: { min: 600000, max: 900000, currency: "INR" },
    eligibility: "2026–2027 graduates, CS/IT or equivalent",
    sourceUrl: "https://careers.kestrel.example/jobs/102",
    description: "Design secure REST APIs and data pipelines backed by MongoDB.",
    expiresAt: "2028-05-15T23:59:59Z",
  },
  {
    externalId: "SL-FIX-103",
    sourceName: "Hirevia AI Campus Demo",
    company: "Banyan FinTech",
    role: "Java Backend Trainee",
    skills: ["Java", "Spring Boot", "PostgreSQL", "SQL", "Unit Testing"],
    location: "Hyderabad",
    workMode: "onsite",
    salary: { min: 550000, max: 800000, currency: "INR" },
    eligibility: "No active backlogs, strong OOP fundamentals",
    sourceUrl: "https://careers.banyan.example/jobs/103",
    description: "Maintain payment ledger microservices written in Java and Spring.",
    expiresAt: "2028-04-20T23:59:59Z",
  },
  {
    externalId: "SL-FIX-104",
    sourceName: "Hirevia AI Campus Demo",
    company: "Orbit Labs",
    role: "Full-Stack Developer",
    skills: ["JavaScript", "TypeScript", "React", "Node.js", "PostgreSQL"],
    location: "Mumbai",
    workMode: "hybrid",
    salary: { min: 700000, max: 1100000, currency: "INR" },
    eligibility: "B.Tech / M.Tech 2026–2027 batch",
    sourceUrl: "https://careers.orbit.example/jobs/104",
    description: "Work end-to-end across React frontends and Node.js services.",
    expiresAt: "2028-07-01T23:59:59Z",
  },
  {
    externalId: "SL-FIX-105",
    sourceName: "Hirevia AI Campus Demo",
    company: "Cedar Systems",
    role: "QA Automation Engineer",
    skills: ["Playwright", "Testing", "JavaScript", "CI/CD", "Git"],
    location: "Chennai",
    workMode: "remote",
    salary: { min: 400000, max: 600000, currency: "INR" },
    eligibility: "Open to all engineering branches",
    sourceUrl: "https://careers.cedar.example/jobs/105",
    description: "Automate browser regression suites and integrate checks into CI.",
    expiresAt: "2028-03-31T23:59:59Z",
  },
  {
    externalId: "SL-FIX-106",
    sourceName: "Hirevia AI Campus Demo",
    company: "Lumen Archive",
    role: "Junior Web Developer (Closed Drive)",
    skills: ["HTML", "CSS", "JavaScript"],
    location: "Delhi",
    workMode: "onsite",
    salary: { min: 350000, max: 500000, currency: "INR" },
    eligibility: "2025 batch",
    sourceUrl: "https://careers.lumen.example/jobs/106",
    description: "Sample expired listing to verify bookmark preservation after expiry.",
    expiresAt: "2024-01-01T00:00:00Z",
  },
];

export function localFixtureFeed(items = FICTIONAL_LOCAL_FIXTURES) {
  return {
    name: "local-fixtures",
    configured: true,
    async fetchListings() {
      return items;
    },
  };
}

export function httpJsonFeed(env = process.env) {
  const feedUrl = (env.JOB_FEED_URL || "").trim();
  if (!feedUrl) return localFixtureFeed();
  if (!URL.canParse(feedUrl)) {
    throw Error("JOB_FEED_URL must be a valid URL.");
  }
  const parsed = new URL(feedUrl);
  const local = env.NODE_ENV !== "production" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
  if (!(parsed.protocol === "https:" || (local && parsed.protocol === "http:"))) {
    throw Error("JOB_FEED_URL must use HTTPS in production.");
  }
  return {
    name: "authorized-feed",
    configured: true,
    async fetchListings() {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const headers = { Accept: "application/json" };
        if (env.JOB_FEED_TOKEN) headers.Authorization = `Bearer ${env.JOB_FEED_TOKEN}`;
        const res = await fetch(parsed.href, { headers, signal: controller.signal });
        if (!res.ok) throw Error(`Feed returned HTTP ${res.status}.`);
        const data = await res.json();
        return Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
