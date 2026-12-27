export const SKILLS_WEIGHT = 0.6;
export const KEYWORDS_WEIGHT = 0.4;

export const SKILL_DICTIONARY = [
  "javascript", "typescript", "react", "next.js", "vue", "angular", "html", "css", "tailwind",
  "node.js", "express", "nestjs", "mongodb", "postgresql", "mysql", "sql", "redis", "graphql",
  "rest", "api", "python", "django", "flask", "fastapi", "java", "spring", "c++", "c#", "go",
  "rust", "docker", "kubernetes", "aws", "gcp", "azure", "linux", "git", "ci/cd", "github actions",
  "jest", "vitest", "cypress", "playwright", "testing", "unit testing", "microservices",
  "websockets", "socket.io", "oauth", "jwt", "agile", "scrum", "figma", "webpack", "vite",
  "machine learning", "pandas", "numpy", "tensorflow", "pytorch", "data structures", "algorithms",
];

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "you", "your", "our", "are", "will", "this", "that", "from",
  "have", "has", "was", "were", "but", "not", "all", "can", "into", "about", "more", "than",
  "who", "what", "when", "where", "how", "why", "such", "also", "must", "should", "able",
  "using", "used", "use", "work", "working", "team", "role", "job", "position", "company",
  "candidate", "ideal", "looking", "seeking", "strong", "good", "great", "plus", "preferred",
  "required", "requirements", "responsibilities", "qualifications", "experience", "years",
  "year", "degree", "bachelor", "master", "computer", "science", "software", "engineer",
  "developer", "skills", "knowledge", "understanding", "ability", "build", "building",
  "design", "develop", "developing", "maintain", "write", "writing", "help", "support",
  "include", "including", "within", "across", "other", "new", "high", "well", "very",
  "email_redacted", "phone_redacted", "url_redacted", "postal_redacted",
]);

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function skillPattern(skill) {
  const escaped = escapeRegExp(skill);
  const left = /^[a-z0-9]/i.test(skill) ? "(?<![a-z0-9])" : "";
  const right = /[a-z0-9]$/i.test(skill) ? "(?![a-z0-9])" : "";
  return new RegExp(left + escaped + right, "i");
}

function findSnippet(text, term) {
  const match = skillPattern(term).exec(text);
  if (!match) return "";
  const start = Math.max(0, match.index - 35);
  const end = Math.min(text.length, match.index + match[0].length + 45);
  const slice = text.slice(start, end).replace(/\s+/g, " ").trim();
  return (start > 0 ? "…" : "") + slice + (end < text.length ? "…" : "");
}

export function extractSkills(text) {
  return SKILL_DICTIONARY.filter((skill) => skillPattern(skill).test(text)).sort();
}

function extractKeywords(text, excludedSkills) {
  const excluded = new Set();
  for (const skill of excludedSkills) {
    for (const part of skill.toLowerCase().split(/[^a-z0-9]+/)) {
      if (part) excluded.add(part);
    }
  }
  const counts = new Map();
  const tokens = String(text || "")
    .toLowerCase()
    .match(/[a-z][a-z0-9+#.-]{2,24}/g) || [];
  for (const raw of tokens) {
    const token = raw.replace(/[.,-]+$/g, "");
    if (token.length < 3 || STOP_WORDS.has(token) || excluded.has(token)) continue;
    counts.set(token, (counts.get(token) || 0) + 1);
  }
  // Deterministic ordering: frequency desc, then alphabetical asc.
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 30)
    .map(([word]) => word)
    .sort();
}

export function scoreResume(redactedResumeText, jobDescription) {
  const resumeText = String(redactedResumeText || "");
  const jdText = String(jobDescription || "").trim();

  const requiredSkills = extractSkills(jdText);
  const requiredKeywords = extractKeywords(jdText, requiredSkills);

  if (!requiredSkills.length && !requiredKeywords.length) {
    return {
      score: null,
      scoreLabel: "Hirevia AI estimate",
      emptyRequirements: true,
      breakdown: {
        skillsScore: null,
        keywordsScore: null,
        skillsWeight: SKILLS_WEIGHT,
        keywordsWeight: KEYWORDS_WEIGHT,
        matchedSkills: [],
        missingSkills: [],
        matchedKeywords: [],
        missingKeywords: [],
        evidence: [],
      },
    };
  }

  const matchedSkills = requiredSkills.filter((s) => skillPattern(s).test(resumeText));
  const missingSkills = requiredSkills.filter((s) => !matchedSkills.includes(s));

  const matchedKeywords = requiredKeywords.filter((k) => skillPattern(k).test(resumeText));
  const missingKeywords = requiredKeywords.filter((k) => !matchedKeywords.includes(k));

  const skillsScore = requiredSkills.length
    ? Math.round((matchedSkills.length / requiredSkills.length) * 1000) / 10
    : null;
  const keywordsScore = requiredKeywords.length
    ? Math.round((matchedKeywords.length / requiredKeywords.length) * 1000) / 10
    : null;

  let skillsWeight = SKILLS_WEIGHT;
  let keywordsWeight = KEYWORDS_WEIGHT;
  if (requiredSkills.length && !requiredKeywords.length) {
    skillsWeight = 1;
    keywordsWeight = 0;
  } else if (!requiredSkills.length && requiredKeywords.length) {
    skillsWeight = 0;
    keywordsWeight = 1;
  }

  const weighted =
    (skillsScore !== null ? skillsScore * skillsWeight : 0) +
    (keywordsScore !== null ? keywordsScore * keywordsWeight : 0);
  const score = Math.max(0, Math.min(100, Math.round(weighted)));

  const evidence = [
    ...matchedSkills.slice(0, 20).map((term) => ({
      kind: "skill",
      term,
      snippet: findSnippet(resumeText, term),
    })),
    ...matchedKeywords.slice(0, 15).map((term) => ({
      kind: "keyword",
      term,
      snippet: findSnippet(resumeText, term),
    })),
  ];

  return {
    score,
    scoreLabel: "Hirevia AI estimate",
    emptyRequirements: false,
    breakdown: {
      skillsScore,
      keywordsScore,
      skillsWeight,
      keywordsWeight,
      matchedSkills,
      missingSkills,
      matchedKeywords,
      missingKeywords,
      evidence,
    },
  };
}
