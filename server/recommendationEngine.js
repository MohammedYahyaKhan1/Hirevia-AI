import { labelForSkill, normalizeSkill } from "./skillGap.js";

export const SCORE_LABEL = "Hirevia AI preference fit score (not a hiring probability)";

export const WEIGHT_KEYS = ["skills", "role", "experience", "location", "workMode", "salary"];

export const DEFAULT_WEIGHTS = {
  skills: 35,
  role: 20,
  experience: 15,
  location: 10,
  workMode: 10,
  salary: 10,
};

export function validateWeights(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { error: "Provide ranking weights." };
  }
  const keys = Object.keys(input);
  if (keys.some((k) => !WEIGHT_KEYS.includes(k)) || WEIGHT_KEYS.some((k) => !(k in input))) {
    return { error: "Provide all 6 weights: skills, role, experience, location, workMode, salary." };
  }
  const weights = {};
  let sum = 0;
  for (const key of WEIGHT_KEYS) {
    const val = input[key];
    if (typeof val !== "number" || !Number.isInteger(val) || val < 0 || val > 100) {
      return { error: `Weight for ${key} must be a whole number from 0 to 100.` };
    }
    weights[key] = val;
    sum += val;
  }
  if (sum !== 100) {
    return { error: `Weights must total 100 (currently ${sum}).` };
  }
  return { value: weights };
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function tokens(text) {
  return new Set(
    String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter((t) => t.length >= 2 && !["and", "the", "for", "with", "of", "in"].includes(t)),
  );
}

function normalizeCgpaToTen(cgpa, scale = 10) {
  if (cgpa === null || cgpa === undefined || !Number.isFinite(Number(cgpa))) return null;
  const num = Number(cgpa);
  if (scale === 4) return (num / 4) * 10;
  if (scale === 100) return num / 10;
  return num;
}

export function evaluateEligibility(profile = {}, listing = {}) {
  const raw = String(listing.eligibility || "").trim();
  const checks = [];
  const unmetCriteria = [];
  const unknownCriteria = [];

  if (!raw) {
    return { status: "unknown", checks: [], unmetCriteria: [], unknownCriteria: ["No eligibility rules specified on listing."] };
  }

  // 1. Active backlogs check
  if (/\b(no active backlogs?|0 backlogs?|zero backlogs?)\b/i.test(raw)) {
    const count = profile.backlogCount;
    if (typeof count !== "number" || !Number.isFinite(count)) {
      checks.push({ criterion: "No active backlogs", status: "unknown", detail: "Backlog count not set in profile." });
      unknownCriteria.push("No active backlogs (backlog count missing in profile)");
    } else if (count === 0) {
      checks.push({ criterion: "No active backlogs", status: "met", detail: "Profile backlog count is 0." });
    } else {
      checks.push({ criterion: "No active backlogs", status: "unmet", detail: `Profile reports ${count} backlog(s).` });
      unmetCriteria.push(`Requires no active backlogs (profile has ${count}).`);
    }
  }

  // 2. Minimum CGPA check (assumes listing CGPA threshold is on a 10-point scale unless <= 4)
  const cgpaMatch = raw.match(/\bcgpa\s*(?:>=|>|of|:)?\s*(\d+(?:\.\d+)?)/i);
  if (cgpaMatch) {
    const reqCgpa = Number(cgpaMatch[1]);
    const studentTen = normalizeCgpaToTen(profile.cgpa, profile.cgpaScale ?? 10);
    const reqTen = reqCgpa <= 4 ? (reqCgpa / 4) * 10 : reqCgpa;
    if (studentTen === null) {
      checks.push({ criterion: `CGPA ${reqCgpa}+`, status: "unknown", detail: "CGPA not set in profile." });
      unknownCriteria.push(`CGPA ${reqCgpa}+ (not set in profile)`);
    } else if (studentTen + 1e-9 >= reqTen) {
      checks.push({ criterion: `CGPA ${reqCgpa}+`, status: "met", detail: `Profile CGPA ${profile.cgpa}/${profile.cgpaScale ?? 10} meets threshold.` });
    } else {
      checks.push({ criterion: `CGPA ${reqCgpa}+`, status: "unmet", detail: `Profile CGPA ${profile.cgpa}/${profile.cgpaScale ?? 10} is below ${reqCgpa}.` });
      unmetCriteria.push(`Requires CGPA ${reqCgpa}+ (profile is ${profile.cgpa}/${profile.cgpaScale ?? 10}).`);
    }
  }

  // 3. Graduation year / batch check
  const years = [...new Set((raw.match(/\b(20\d{2})\b/g) || []).map(Number))].sort((a, b) => a - b);
  if (years.length && /\b(batch|graduat|final[- ]year|class of)\b/i.test(raw)) {
    const rangeMatch = raw.match(/\b(20\d{2})\s*[–-]\s*(20\d{2})\b/);
    const minYear = rangeMatch ? Math.min(Number(rangeMatch[1]), Number(rangeMatch[2])) : years[0];
    const maxYear = rangeMatch ? Math.max(Number(rangeMatch[1]), Number(rangeMatch[2])) : years[years.length - 1];
    const label = minYear === maxYear ? `${minYear} graduation batch` : `${minYear}–${maxYear} graduation batch`;
    const gradYear = profile.graduationYear;
    if (!Number.isInteger(gradYear)) {
      checks.push({ criterion: label, status: "unknown", detail: "Graduation year not set in profile." });
      unknownCriteria.push(`${label} (graduation year missing in profile)`);
    } else if (gradYear >= minYear && gradYear <= maxYear) {
      checks.push({ criterion: label, status: "met", detail: `Profile graduation year ${gradYear} is eligible.` });
    } else {
      checks.push({ criterion: label, status: "unmet", detail: `Profile graduation year ${gradYear} is outside ${minYear}–${maxYear}.` });
      unmetCriteria.push(`Requires ${label} (profile is ${gradYear}).`);
    }
  }

  const status = unmetCriteria.length
    ? "ineligible"
    : checks.some((c) => c.status === "met") && unknownCriteria.length === 0
      ? "eligible"
      : "unknown";
  return { status, checks, unmetCriteria, unknownCriteria };
}

export function scoreJobRecommendation(profile = {}, listing = {}, weights = DEFAULT_WEIGHTS) {
  const unknownFields = [];
  const unmetCriteria = [];
  const breakdown = {};

  // 1. Skills
  const profileSkills = new Set((profile.skills || []).map(normalizeSkill).filter(Boolean));
  const listingSkills = [...new Set((listing.skills || []).map(normalizeSkill).filter(Boolean))];
  if (!listingSkills.length) {
    unknownFields.push("listing.skills");
    breakdown.skills = { score: 0, weight: weights.skills, points: 0, status: "unknown", detail: "Listing does not specify skills." };
  } else if (!profileSkills.size) {
    unknownFields.push("profile.skills");
    breakdown.skills = { score: 0, weight: weights.skills, points: 0, status: "unknown", detail: "Add skills in Profile settings to score skill fit." };
  } else {
    const matched = listingSkills.filter((s) => profileSkills.has(s));
    const missing = listingSkills.filter((s) => !profileSkills.has(s));
    const ratio = matched.length / listingSkills.length;
    const points = round1(ratio * weights.skills);
    if (missing.length) unmetCriteria.push(`Missing listed skills: ${missing.map(labelForSkill).join(", ")}.`);
    breakdown.skills = {
      score: round1(ratio * 100),
      weight: weights.skills,
      points,
      status: ratio === 1 ? "matched" : ratio > 0 ? "partial" : "unmet",
      detail: `${matched.length}/${listingSkills.length} listed skills matched.`,
      matched: matched.map(labelForSkill),
      missing: missing.map(labelForSkill),
    };
  }

  // 2. Role
  const targetRoles = (profile.targetRoles || []).map((r) => String(r || "").trim()).filter(Boolean);
  if (!targetRoles.length) {
    unknownFields.push("profile.targetRoles");
    breakdown.role = { score: 0, weight: weights.role, points: 0, status: "unknown", detail: "Add target roles in Profile settings." };
  } else {
    const roleLower = String(listing.role || "").toLowerCase();
    const roleTokens = tokens(listing.role);
    let best = 0;
    for (const target of targetRoles) {
      const tLower = target.toLowerCase();
      if (roleLower === tLower || roleLower.includes(tLower) || tLower.includes(roleLower)) {
        best = 1;
        break;
      }
      const targetToks = tokens(target);
      if (targetToks.size) {
        const overlap = [...targetToks].filter((t) => roleTokens.has(t)).length / targetToks.size;
        if (overlap > best) best = overlap;
      }
    }
    const points = round1(best * weights.role);
    if (best === 0) unmetCriteria.push(`Role "${listing.role}" does not match target roles.`);
    breakdown.role = {
      score: round1(best * 100),
      weight: weights.role,
      points,
      status: best === 1 ? "matched" : best > 0 ? "partial" : "unmet",
      detail: best === 1 ? "Strong match with target role." : best > 0 ? "Partial keyword overlap with target role." : "No overlap with target roles.",
    };
  }

  // 3. Experience
  const expText = String(profile.experience || "").trim();
  const entryCue = /\b(intern|trainee|fresher|junior|entry|graduate)\b/i.test(`${listing.role} ${listing.description || ""}`);
  if (!expText && !entryCue) {
    unknownFields.push("profile.experience");
    breakdown.experience = { score: 0, weight: weights.experience, points: 0, status: "unknown", detail: "Experience not provided in profile." };
  } else {
    const ratio = entryCue ? 1 : expText.length >= 20 ? 1 : 0.5;
    breakdown.experience = {
      score: round1(ratio * 100),
      weight: weights.experience,
      points: round1(ratio * weights.experience),
      status: ratio === 1 ? "matched" : "partial",
      detail: entryCue ? "Entry-level / campus-friendly listing." : "Profile includes experience notes.",
    };
  }

  // 4. Location
  const prefCities = (profile.preferredCities || []).map((c) => c.trim().toLowerCase()).filter(Boolean);
  const jobCity = String(listing.location || "").trim().toLowerCase();
  if (listing.workMode === "remote") {
    breakdown.location = { score: 100, weight: weights.location, points: weights.location, status: "matched", detail: "Remote listing fits any city." };
  } else if (!jobCity) {
    unknownFields.push("listing.location");
    breakdown.location = { score: 0, weight: weights.location, points: 0, status: "unknown", detail: "Listing does not specify a city." };
  } else if (!prefCities.length) {
    unknownFields.push("profile.preferredCities");
    breakdown.location = { score: 0, weight: weights.location, points: 0, status: "unknown", detail: "Add preferred cities in Profile settings." };
  } else {
    const matchedCity = prefCities.some((c) => jobCity === c || jobCity.includes(c));
    if (!matchedCity) unmetCriteria.push(`Location "${listing.location}" is outside preferred cities.`);
    breakdown.location = {
      score: matchedCity ? 100 : 0,
      weight: weights.location,
      points: matchedCity ? weights.location : 0,
      status: matchedCity ? "matched" : "unmet",
      detail: matchedCity ? `Matches preferred city (${listing.location}).` : `Outside preferred cities (${listing.location}).`,
    };
  }

  // 5. Work mode
  const prefMode = profile.workMode || "any";
  const jobMode = listing.workMode || "any";
  const modeMatch = prefMode === "any" || jobMode === "any" || prefMode === jobMode;
  if (!modeMatch) unmetCriteria.push(`Work mode is ${jobMode}, preferred is ${prefMode}.`);
  breakdown.workMode = {
    score: modeMatch ? 100 : 0,
    weight: weights.workMode,
    points: modeMatch ? weights.workMode : 0,
    status: modeMatch ? "matched" : "unmet",
    detail: modeMatch ? `Compatible work mode (${jobMode}).` : `Listing is ${jobMode}; profile prefers ${prefMode}.`,
  };

  // 6. Salary
  if (!listing.salary) {
    unknownFields.push("listing.salary");
    breakdown.salary = { score: 0, weight: weights.salary, points: 0, status: "unknown", detail: "Listing salary not disclosed." };
  } else if (!profile.salaryRange) {
    unknownFields.push("profile.salaryRange");
    breakdown.salary = { score: 0, weight: weights.salary, points: 0, status: "unknown", detail: "Set target INR salary range in Profile settings." };
  } else {
    const targetMin = profile.salaryRange.min;
    const jobMax = listing.salary.max;
    const ratio = jobMax >= targetMin ? 1 : jobMax >= targetMin * 0.8 ? 0.5 : 0;
    if (ratio === 0) unmetCriteria.push(`Max salary INR ${jobMax.toLocaleString("en-IN")} is below target min INR ${targetMin.toLocaleString("en-IN")}.`);
    breakdown.salary = {
      score: round1(ratio * 100),
      weight: weights.salary,
      points: round1(ratio * weights.salary),
      status: ratio === 1 ? "matched" : ratio > 0 ? "partial" : "unmet",
      detail: ratio === 1 ? "Listing range meets target minimum." : ratio > 0 ? "Listing max is close to target minimum." : "Listing range is below target minimum.",
    };
  }

  const totalScore = round1(
    Object.values(breakdown).reduce((sum, item) => sum + item.points, 0),
  );
  const eligibility = evaluateEligibility(profile, listing);
  const allUnmet = [...eligibility.unmetCriteria, ...unmetCriteria];

  return {
    totalScore,
    scoreLabel: SCORE_LABEL,
    breakdown,
    eligibility,
    unknownFields,
    unmetCriteria: allUnmet,
  };
}

export function rankRecommendations(profile, listings, weights = DEFAULT_WEIGHTS) {
  const statusRank = { eligible: 0, unknown: 1, ineligible: 2 };
  const ranked = listings.map((listing) => ({
    listing,
    ...scoreJobRecommendation(profile, listing, weights),
  }));
  ranked.sort(
    (a, b) =>
      (statusRank[a.eligibility.status] ?? 1) - (statusRank[b.eligibility.status] ?? 1) ||
      b.totalScore - a.totalScore ||
      a.listing.company.toLowerCase().localeCompare(b.listing.company.toLowerCase()) ||
      a.listing.role.toLowerCase().localeCompare(b.listing.role.toLowerCase()) ||
      String(a.listing._id || a.listing.id).localeCompare(String(b.listing._id || b.listing.id)),
  );
  return ranked;
}
