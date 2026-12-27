import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { SKILL_DICTIONARY, skillPattern } from "./resumeScorer.js";

export const SKILL_LABELS = {
  javascript: "JavaScript",
  typescript: "TypeScript",
  react: "React",
  "next.js": "Next.js",
  vue: "Vue.js",
  angular: "Angular",
  html: "HTML",
  css: "CSS",
  tailwind: "Tailwind CSS",
  "node.js": "Node.js",
  express: "Express",
  nestjs: "NestJS",
  mongodb: "MongoDB",
  postgresql: "PostgreSQL",
  mysql: "MySQL",
  sql: "SQL",
  redis: "Redis",
  graphql: "GraphQL",
  rest: "REST",
  api: "API Design",
  python: "Python",
  django: "Django",
  flask: "Flask",
  fastapi: "FastAPI",
  java: "Java",
  spring: "Spring",
  "c++": "C++",
  "c#": "C#",
  go: "Go",
  rust: "Rust",
  docker: "Docker",
  kubernetes: "Kubernetes",
  aws: "AWS",
  gcp: "GCP",
  azure: "Azure",
  linux: "Linux",
  git: "Git",
  "ci/cd": "CI/CD",
  "github actions": "GitHub Actions",
  jest: "Jest",
  vitest: "Vitest",
  cypress: "Cypress",
  playwright: "Playwright",
  testing: "Testing",
  "unit testing": "Unit Testing",
  microservices: "Microservices",
  websockets: "WebSockets",
  "socket.io": "Socket.IO",
  oauth: "OAuth",
  jwt: "JWT",
  agile: "Agile",
  scrum: "Scrum",
  figma: "Figma",
  webpack: "Webpack",
  vite: "Vite",
  "machine learning": "Machine Learning",
  pandas: "Pandas",
  numpy: "NumPy",
  tensorflow: "TensorFlow",
  pytorch: "PyTorch",
  "data structures": "Data Structures",
  algorithms: "Algorithms",
};

// Map alternate spellings/abbreviations to canonical skill keys from feature 20's dictionary.
// Note: Java and JavaScript remain strictly distinct canonical keys.
export const SKILL_ALIASES = {
  "react.js": "react",
  reactjs: "react",
  "react js": "react",
  "node.js": "node.js",
  nodejs: "node.js",
  "node js": "node.js",
  node: "node.js",
  "next.js": "next.js",
  nextjs: "next.js",
  "next js": "next.js",
  "vue.js": "vue",
  vuejs: "vue",
  angularjs: "angular",
  "express.js": "express",
  expressjs: "express",
  javascript: "javascript",
  js: "javascript",
  ecmascript: "javascript",
  es6: "javascript",
  "vanilla js": "javascript",
  typescript: "typescript",
  ts: "typescript",
  java: "java",
  "core java": "java",
  "java se": "java",
  "java ee": "java",
  mongo: "mongodb",
  "mongo db": "mongodb",
  postgres: "postgresql",
  psql: "postgresql",
  k8s: "kubernetes",
  html5: "html",
  css3: "css",
  tailwindcss: "tailwind",
  "tailwind css": "tailwind",
  "rest api": "rest",
  "rest apis": "rest",
  restful: "rest",
  "restful api": "rest",
  "restful apis": "rest",
  cicd: "ci/cd",
  "ci cd": "ci/cd",
  "amazon web services": "aws",
  "google cloud": "gcp",
  "google cloud platform": "gcp",
  cpp: "c++",
  csharp: "c#",
  "spring boot": "spring",
  websocket: "websockets",
  socketio: "socket.io",
  "unit test": "unit testing",
  "unit tests": "unit testing",
  ml: "machine learning",
  dsa: "data structures",
};

export const ROLE_PRESETS = {
  "Frontend Developer": {
    required: ["html", "css", "javascript", "react", "git", "testing"],
    optional: ["typescript", "next.js", "tailwind", "vite", "figma", "playwright"],
  },
  "Backend Developer": {
    required: ["node.js", "express", "sql", "mongodb", "rest", "git", "testing"],
    optional: ["postgresql", "redis", "docker", "kubernetes", "aws", "ci/cd", "oauth"],
  },
  "Full-Stack Developer": {
    required: ["javascript", "react", "node.js", "express", "mongodb", "rest", "git"],
    optional: ["typescript", "docker", "postgresql", "testing", "ci/cd", "socket.io", "aws"],
  },
  "Java Backend Developer": {
    required: ["java", "spring", "sql", "rest", "git", "unit testing"],
    optional: ["docker", "kubernetes", "postgresql", "microservices", "aws", "ci/cd"],
  },
};

export function labelForSkill(canonical) {
  return SKILL_LABELS[canonical] || canonical.charAt(0).toUpperCase() + canonical.slice(1);
}

export function normalizeSkill(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^[,;:|/]+|[,;:|/]+$/g, "");
  if (!cleaned) return "";
  if (SKILL_ALIASES[cleaned]) return SKILL_ALIASES[cleaned];
  if (SKILL_DICTIONARY.includes(cleaned)) return cleaned;
  // Also strip trailing ".js" only if the stripped root is a known alias/skill (e.g., "react.js" -> "react")
  const withoutJs = cleaned.endsWith(".js") ? cleaned.slice(0, -3) : "";
  if (withoutJs && (SKILL_ALIASES[withoutJs] || SKILL_DICTIONARY.includes(withoutJs))) {
    return SKILL_ALIASES[withoutJs] || withoutJs;
  }
  return cleaned;
}

const ALL_MATCH_TERMS = [
  ...new Set([...Object.keys(SKILL_ALIASES), ...SKILL_DICTIONARY]),
].sort((a, b) => b.length - a.length); // longest terms first so "javascript" / "socket.io" match cleanly

export function extractNormalizedSkills(text) {
  const found = new Set();
  const aliasHits = [];
  const source = String(text || "");
  for (const term of ALL_MATCH_TERMS) {
    if (!skillPattern(term).test(source)) continue;
    const canonical = SKILL_ALIASES[term] || term;
    if (!found.has(canonical)) {
      found.add(canonical);
      if (term !== canonical) aliasHits.push({ alias: term, canonical });
    }
  }
  return { skills: [...found].sort(), aliasHits };
}

const OPTIONAL_CUE = /\b(?:nice[\s-]to[\s-]have|preferred|optional|bonus|good[\s-]to[\s-]have|plus|desired|would be a plus)\b/i;
const REQUIRED_CUE = /\b(?:required|requirements|must[\s-]have|mandatory|minimum qualifications|basic qualifications|essential|core skills|what you(?:'|’)ll need)\b/i;

export function splitRequirementSections(text) {
  const requiredLines = [];
  const optionalLines = [];
  let mode = "required";
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (OPTIONAL_CUE.test(line)) {
      mode = "optional";
      const afterColon = line.split(/:\s*/).slice(1).join(": ");
      if (afterColon) optionalLines.push(afterColon);
      continue;
    }
    if (REQUIRED_CUE.test(line)) {
      mode = "required";
      const afterColon = line.split(/:\s*/).slice(1).join(": ");
      if (afterColon) requiredLines.push(afterColon);
      continue;
    }
    if (mode === "optional") optionalLines.push(line);
    else requiredLines.push(line);
  }
  return { requiredText: requiredLines.join("\n"), optionalText: optionalLines.join("\n") };
}

export function extractVerifiedSkills(verifiedRecords) {
  if (!Array.isArray(verifiedRecords)) return [];
  const out = new Set();
  for (const rec of verifiedRecords) {
    if (!rec || typeof rec !== "object") continue;
    if (typeof rec.skill === "string") {
      const norm = normalizeSkill(rec.skill);
      if (norm) out.add(norm);
    }
    if (Array.isArray(rec.skills)) {
      for (const s of rec.skills) {
        const norm = normalizeSkill(s);
        if (norm) out.add(norm);
      }
    }
    if (rec.verified === true && typeof rec.label === "string") {
      const { skills } = extractNormalizedSkills(rec.label);
      for (const s of skills) out.add(s);
    }
  }
  return [...out].sort();
}

export function analyzeSkillGaps({ profileSkills = [], verifiedRecords = [], sources = [] }) {
  const selfReportedSet = new Set();
  const aliasMerges = [];
  for (const raw of profileSkills) {
    const norm = normalizeSkill(raw);
    if (!norm) continue;
    selfReportedSet.add(norm);
    if (String(raw).trim().toLowerCase() !== norm) {
      aliasMerges.push({ raw: String(raw).trim(), canonical: norm, label: labelForSkill(norm) });
    }
  }

  const verifiedList = extractVerifiedSkills(verifiedRecords);
  const verifiedSet = new Set(verifiedList);
  const knownSet = new Set([...selfReportedSet, ...verifiedSet]);

  const stats = new Map();
  const ensure = (skill) => {
    if (!stats.has(skill)) {
      stats.set(skill, { skill, label: labelForSkill(skill), requiredCount: 0, optionalCount: 0, sources: [] });
    }
    return stats.get(skill);
  };

  for (const src of sources) {
    let reqSkills = [];
    let optSkills = [];
    if (src.preset) {
      reqSkills = src.preset.required.map(normalizeSkill).filter(Boolean);
      optSkills = src.preset.optional.map(normalizeSkill).filter((s) => s && !reqSkills.includes(s));
    } else {
      const { requiredText, optionalText } = splitRequirementSections(src.text || "");
      const reqRes = extractNormalizedSkills(requiredText);
      const optRes = extractNormalizedSkills(optionalText);
      reqSkills = reqRes.skills;
      optSkills = optRes.skills.filter((s) => !reqSkills.includes(s));
      for (const hit of [...reqRes.aliasHits, ...optRes.aliasHits]) {
        aliasMerges.push({ raw: hit.alias, canonical: hit.canonical, label: labelForSkill(hit.canonical) });
      }
    }

    for (const skill of new Set(reqSkills)) {
      const entry = ensure(skill);
      entry.requiredCount++;
      entry.sources.push({ name: src.name, kind: "required" });
    }
    for (const skill of new Set(optSkills)) {
      const entry = ensure(skill);
      entry.optionalCount++;
      entry.sources.push({ name: src.name, kind: "optional" });
    }
  }

  const matchedSkills = [];
  const suggestedSkills = [];
  let requiredTotal = 0;
  let requiredMatched = 0;
  let optionalTotal = 0;
  let optionalMatched = 0;

  for (const entry of stats.values()) {
    const totalCount = entry.requiredCount + entry.optionalCount;
    const priority = entry.requiredCount > 0 ? "required" : "optional";
    const row = {
      skill: entry.skill,
      label: entry.label,
      priority,
      requiredCount: entry.requiredCount,
      optionalCount: entry.optionalCount,
      totalCount,
      verified: verifiedSet.has(entry.skill),
      selfReported: selfReportedSet.has(entry.skill),
      sources: entry.sources,
    };

    if (entry.requiredCount > 0) requiredTotal++;
    else optionalTotal++;

    if (knownSet.has(entry.skill)) {
      if (entry.requiredCount > 0) requiredMatched++;
      else optionalMatched++;
      matchedSkills.push(row);
    } else {
      suggestedSkills.push(row);
    }
  }

  const byRank = (a, b) =>
    b.requiredCount - a.requiredCount ||
    b.totalCount - a.totalCount ||
    b.optionalCount - a.optionalCount ||
    a.label.localeCompare(b.label);

  matchedSkills.sort(byRank);
  suggestedSkills.sort(byRank);

  const uniqueAliases = [];
  const seenAlias = new Set();
  for (const item of aliasMerges) {
    const key = item.raw.toLowerCase() + "->" + item.canonical;
    if (!seenAlias.has(key)) {
      seenAlias.add(key);
      uniqueAliases.push(item);
    }
  }

  const allTotal = requiredTotal + optionalTotal;
  const allMatched = requiredMatched + optionalMatched;

  return {
    selfReportedSkills: [...selfReportedSet].sort().map((s) => ({ skill: s, label: labelForSkill(s) })),
    verifiedSkills: verifiedList.map((s) => ({ skill: s, label: labelForSkill(s) })),
    suggestedSkills,
    requiredGaps: suggestedSkills.filter((s) => s.priority === "required"),
    optionalGaps: suggestedSkills.filter((s) => s.priority === "optional"),
    matchedSkills,
    aliasMerges: uniqueAliases,
    summary: {
      sourcesCount: sources.length,
      requiredTotal,
      requiredMatched,
      optionalTotal,
      optionalMatched,
      coveragePercent: allTotal > 0 ? Math.round((allMatched / allTotal) * 100) : null,
    },
  };
}

function buildWeeklyPlan(gaps, maxWeeks = 4) {
  const count = Math.min(Math.max(1, Number(maxWeeks) || 4), 12);
  const selected = gaps.slice(0, count);
  return selected.map((gap, index) => ({
    week: index + 1,
    skill: gap.skill,
    label: gap.label,
    priority: gap.priority,
    milestone: `Build and verify a small working example demonstrating ${gap.label}.`,
    tasks: [
      {
        id: randomUUID().slice(0, 12),
        title: `Review core ${gap.label} concepts and official documentation.`,
        completed: false,
        completedAt: null,
      },
      {
        id: randomUUID().slice(0, 12),
        title: `Complete one hands-on exercise focused on ${gap.label}.`,
        completed: false,
        completedAt: null,
      },
      {
        id: randomUUID().slice(0, 12),
        title: `Add a small ${gap.label} feature to a practice project and note what you verified.`,
        completed: false,
        completedAt: null,
      },
    ],
  }));
}

export function computePlanProgress(weeks) {
  let totalTasks = 0;
  let completedTasks = 0;
  let completedWeeks = 0;
  for (const week of weeks || []) {
    const tasks = week.tasks || [];
    totalTasks += tasks.length;
    const done = tasks.filter((t) => t.completed).length;
    completedTasks += done;
    if (tasks.length > 0 && done === tasks.length) completedWeeks++;
  }
  return {
    totalTasks,
    completedTasks,
    percent: totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0,
    totalWeeks: (weeks || []).length,
    completedWeeks,
  };
}

function publicDescription(doc) {
  return {
    id: String(doc._id),
    title: doc.title,
    company: doc.company || "",
    targetRole: doc.targetRole || "",
    text: doc.text,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function publicPlan(doc) {
  return {
    id: String(doc._id),
    title: doc.title,
    sourceSummary: doc.sourceSummary,
    weeks: doc.weeks,
    progress: computePlanProgress(doc.weeks),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function installSkillGap(app, db) {
  const { savedJobDescriptions, learningPlans } = db;
  const base = "/api/skill-gap";

  async function resolveSources(ownerId, body) {
    const sources = [];
    const { targetRole, descriptionIds, adHocText } = body || {};

    if (targetRole !== undefined && targetRole !== "") {
      if (typeof targetRole !== "string" || !(targetRole in ROLE_PRESETS)) {
        return { error: "Select a valid target role preset." };
      }
      sources.push({ name: targetRole + " (preset)", preset: ROLE_PRESETS[targetRole] });
    }

    if (descriptionIds !== undefined) {
      if (!Array.isArray(descriptionIds) || descriptionIds.length > 20 ||
          descriptionIds.some((id) => typeof id !== "string" || !ObjectId.isValid(id))) {
        return { error: "Provide valid saved job description IDs." };
      }
      if (descriptionIds.length) {
        const docs = await savedJobDescriptions.find({
          ownerId,
          _id: { $in: descriptionIds.map((id) => new ObjectId(id)) },
        }).toArray();
        if (docs.length !== new Set(descriptionIds).size) {
          return { status: 404, error: "One or more saved descriptions were not found." };
        }
        for (const doc of docs) {
          sources.push({
            name: doc.company ? `${doc.company} — ${doc.title}` : doc.title,
            text: doc.text,
          });
        }
      }
    }

    if (adHocText !== undefined && adHocText !== "") {
      if (typeof adHocText !== "string" || adHocText.length > 10000) {
        return { error: "Job description text must be 10,000 characters or fewer." };
      }
      if (adHocText.trim()) sources.push({ name: "Pasted description", text: adHocText });
    }

    if (!sources.length) {
      return { error: "Choose a target role, select saved job descriptions, or paste a description." };
    }
    return { sources };
  }

  app.get(base, async (req, res) => {
    const [descriptions, plans] = await Promise.all([
      savedJobDescriptions.find({ ownerId: req.ownerId }).sort({ updatedAt: -1 }).limit(100).toArray(),
      learningPlans.find({ ownerId: req.ownerId }).sort({ createdAt: -1 }).limit(30).toArray(),
    ]);
    const profileSkills = Array.isArray(req.user.profile?.skills) ? req.user.profile.skills : [];
    res.json({
      presets: Object.entries(ROLE_PRESETS).map(([name, val]) => ({
        name,
        required: val.required.map(labelForSkill),
        optional: val.optional.map(labelForSkill),
      })),
      descriptions: descriptions.map(publicDescription),
      plans: plans.map(publicPlan),
      selfReportedSkills: profileSkills.map((raw) => ({
        raw,
        skill: normalizeSkill(raw),
        label: labelForSkill(normalizeSkill(raw)),
      })),
      verifiedSkills: extractVerifiedSkills(req.user.verifiedRecords).map((s) => ({
        skill: s,
        label: labelForSkill(s),
      })),
    });
  });

  app.post(base + "/descriptions", async (req, res) => {
    const { title, company = "", targetRole = "", text } = req.body || {};
    if (typeof title !== "string" || !title.trim() || title.trim().length > 100) {
      return res.status(400).json({ error: "Enter a title of 1 to 100 characters." });
    }
    if (typeof company !== "string" || company.trim().length > 80) {
      return res.status(400).json({ error: "Company must be 80 characters or fewer." });
    }
    if (typeof targetRole !== "string" || targetRole.trim().length > 100) {
      return res.status(400).json({ error: "Target role must be 100 characters or fewer." });
    }
    if (typeof text !== "string" || !text.trim() || text.length > 10000) {
      return res.status(400).json({ error: "Enter description text (max 10,000 characters)." });
    }
    const now = new Date();
    const record = {
      _id: new ObjectId(),
      ownerId: req.ownerId,
      title: title.trim(),
      company: company.trim(),
      targetRole: targetRole.trim(),
      text: text.trim(),
      createdAt: now,
      updatedAt: now,
    };
    await savedJobDescriptions.insertOne(record);
    res.status(201).json(publicDescription(record));
  });

  app.delete(base + "/descriptions/:descId", async (req, res) => {
    const id = req.params.descId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid description ID." });
    const result = await savedJobDescriptions.deleteOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!result.deletedCount) return res.status(404).json({ error: "Saved description not found." });
    res.sendStatus(204);
  });

  app.post(base + "/analyze", async (req, res) => {
    const resolved = await resolveSources(req.ownerId, req.body);
    if (resolved.error) return res.status(resolved.status || 400).json({ error: resolved.error });
    const profileSkills = Array.isArray(req.user.profile?.skills) ? req.user.profile.skills : [];
    const report = analyzeSkillGaps({
      profileSkills,
      verifiedRecords: req.user.verifiedRecords,
      sources: resolved.sources,
    });
    res.json(report);
  });

  app.post(base + "/plan", async (req, res) => {
    const resolved = await resolveSources(req.ownerId, req.body);
    if (resolved.error) return res.status(resolved.status || 400).json({ error: resolved.error });
    const maxWeeks = req.body?.maxWeeks ?? 4;
    if (!Number.isInteger(maxWeeks) || maxWeeks < 1 || maxWeeks > 12) {
      return res.status(400).json({ error: "Weeks must be a whole number from 1 to 12." });
    }
    const profileSkills = Array.isArray(req.user.profile?.skills) ? req.user.profile.skills : [];
    const report = analyzeSkillGaps({
      profileSkills,
      verifiedRecords: req.user.verifiedRecords,
      sources: resolved.sources,
    });
    if (!report.suggestedSkills.length) {
      return res.status(400).json({ error: "No skill gaps detected for the selected role/descriptions." });
    }
    const weeks = buildWeeklyPlan(report.suggestedSkills, maxWeeks);
    const title = typeof req.body?.title === "string" && req.body.title.trim()
      ? req.body.title.trim().slice(0, 120)
      : `Learning plan (${resolved.sources.map((s) => s.name).join(", ")})`.slice(0, 120);
    const now = new Date();
    const record = {
      _id: new ObjectId(),
      ownerId: req.ownerId,
      title,
      sourceSummary: resolved.sources.map((s) => s.name).join(", ").slice(0, 240),
      weeks,
      progress: computePlanProgress(weeks),
      createdAt: now,
      updatedAt: now,
    };
    await learningPlans.insertOne(record);
    res.status(201).json(publicPlan(record));
  });

  app.patch(base + "/plan/:planId/tasks/:taskId", async (req, res) => {
    const { planId, taskId } = req.params;
    if (!ObjectId.isValid(planId)) return res.status(400).json({ error: "Invalid plan ID." });
    if (typeof req.body?.completed !== "boolean") {
      return res.status(400).json({ error: "Supply completed as true or false." });
    }
    const plan = await learningPlans.findOne({ _id: new ObjectId(planId), ownerId: req.ownerId });
    if (!plan) return res.status(404).json({ error: "Learning plan not found." });

    let found = false;
    const now = new Date();
    const nextWeeks = (plan.weeks || []).map((week) => ({
      ...week,
      tasks: (week.tasks || []).map((task) => {
        if (task.id !== taskId) return task;
        found = true;
        return {
          ...task,
          completed: req.body.completed,
          completedAt: req.body.completed ? now : null,
        };
      }),
    }));
    if (!found) return res.status(404).json({ error: "Task not found." });

    const progress = computePlanProgress(nextWeeks);
    const updated = await learningPlans.findOneAndUpdate(
      { _id: plan._id, ownerId: req.ownerId },
      { $set: { weeks: nextWeeks, progress, updatedAt: now } },
      { returnDocument: "after" },
    );
    res.json(publicPlan(updated));
  });

  app.delete(base + "/plan/:planId", async (req, res) => {
    const id = req.params.planId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid plan ID." });
    const result = await learningPlans.deleteOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!result.deletedCount) return res.status(404).json({ error: "Learning plan not found." });
    res.sendStatus(204);
  });
}
