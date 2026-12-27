import { stages, limits } from "../fields.js";

const GENERIC_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com",
  "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com",
  "greenhouse.io", "lever.co", "ashbyhq.com", "myworkdayjobs.com", "workday.com",
  "smartrecruiters.com", "icims.com", "jobvite.com", "bamboohr.com", "linkedin.com",
]);

const STOP_WORDS = new Set(["the", "and", "for", "with", "your", "from", "our", "at", "to", "in", "of", "on", "a", "an", "is", "are", "be", "we", "you", "job", "role", "position", "application"]);

export function sanitizeEmailText(raw, maxLen = 4000) {
  if (typeof raw !== "string" || !raw) return "";
  let text = raw
    // Remove dangerous HTML blocks completely before stripping remaining tags.
    .replace(/<(script|style|iframe|object|embed|svg|noscript)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    // Decode common HTML entities safely.
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    // Strip control characters, zero-width chars, and bidi overrides used in spoofing attacks.
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    // Strip dangerous URI schemes.
    .replace(/\b(?:javascript|vbscript|data):[^\s]*/gi, "[removed-link]")
    .replace(/\s+/g, " ")
    .trim();
  // Neutralize leading spreadsheet formula characters in plain-text summaries.
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return text.slice(0, maxLen);
}

function normalizeTokenText(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenSet(value) {
  return new Set(
    normalizeTokenText(value)
      .split(" ")
      .filter((t) => t.length >= 2 && !STOP_WORDS.has(t)),
  );
}

export function extractFromDomain(fromHeader) {
  if (typeof fromHeader !== "string" || !fromHeader) return "";
  // Extract email address before tag stripping so "Name <hr@acme.example>" keeps the domain.
  const angleMatch = fromHeader.match(/<[^<>\s@]+@([a-z0-9.-]+\.[a-z]{2,})>/i);
  if (angleMatch) return angleMatch[1].toLowerCase().slice(0, 120);
  const plainMatch = fromHeader.match(/@([a-z0-9.-]+\.[a-z]{2,})/i);
  return plainMatch ? plainMatch[1].toLowerCase().slice(0, 120) : "";
}

function titleCaseDomain(domain) {
  if (!domain) return "";
  const parts = domain.split(".");
  // Skip subdomains like mail.acme.com / careers.acme.com
  const base = parts.length >= 3 && ["mail", "careers", "jobs", "no-reply", "noreply", "hr", "talent", "recruiting"].includes(parts[0])
    ? parts[1]
    : parts[0];
  if (!base || base.length < 2) return "";
  return base.charAt(0).toUpperCase() + base.slice(1);
}

function detectStage(text) {
  const lower = text.toLowerCase();
  if (/\b(withdrew|withdrawn|application withdrawn|you have withdrawn)\b/.test(lower)) {
    return { stage: "Closed", closedReason: "Withdrawn", confidence: "high" };
  }
  if (/\b(not moving forward|unfortunately|regret to inform|decided to pursue other|will not be proceeding|not selected|rejected|position has been filled|unable to offer)\b/.test(lower)) {
    return { stage: "Closed", closedReason: "Rejected", confidence: "high" };
  }
  if (/\b(pleased to offer|offer letter|formal offer|extend an offer|congratulations.{0,30}offer|job offer)\b/.test(lower)) {
    return { stage: "Offer", closedReason: "", confidence: "high" };
  }
  if (/\b(schedule.{0,20}interview|interview invitation|invite you to interview|technical interview|panel interview|onsite interview|hiring manager interview|virtual interview)\b/.test(lower)) {
    return { stage: "Interview", closedReason: "", confidence: "high" };
  }
  if (/\b(phone screen|recruiter call|introductory call|screening call|coding assessment|take-home|online assessment|shortlisted|moving forward to the next)\b/.test(lower)) {
    return { stage: "Screening", closedReason: "", confidence: "medium" };
  }
  if (/\b(application received|thank you for applying|thanks for applying|we received your application|application submitted)\b/.test(lower)) {
    return { stage: "Applied", closedReason: "", confidence: "medium" };
  }
  return { stage: "Applied", closedReason: "", confidence: "low" };
}

function extractInterviewDateTime(text) {
  // Prefer explicit ISO date YYYY-MM-DD
  const isoMatch = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  let interviewDate = "";
  if (isoMatch) {
    const candidate = isoMatch[1];
    if (!Number.isNaN(Date.parse(candidate)) && new Date(candidate).toISOString().slice(0, 10) === candidate) {
      interviewDate = candidate;
    }
  }
  // Optional 24h time HH:mm
  const timeMatch = text.match(/\b([01]\d|2[0-3]):([0-5]\d)\b/);
  const interviewTime = timeMatch ? `${timeMatch[1]}:${timeMatch[2]}` : "";
  return { interviewDate, interviewTime };
}

function extractRequisitionId(text) {
  const match = text.match(/\b(?:req(?:uisition)?|job|ref(?:erence)?)\s*(?:id|#|no\.?)?:?\s*([A-Z0-9][A-Z0-9._-]{2,29})\b/i);
  return match ? match[1].trim().slice(0, limits.requisitionId) : "";
}

function extractCompany(subject, body, fromDomain) {
  const patterns = [
    /\b(?:application|interview|offer|update)\s+(?:with|at|from)\s+([A-Z][A-Za-z0-9&.' -]{1,40}?)(?:\s*[-–|.,:\n]|$)/,
    /^([A-Z][A-Za-z0-9&.' -]{1,35}?)\s*[-–:|]\s*(?:application|interview|offer|update|thank you|your)/i,
    /\bthank you for applying to\s+([A-Z][A-Za-z0-9&.' -]{1,40}?)(?:\s*[-–|.,!\n]|$)/i,
  ];
  for (const source of [subject, body]) {
    for (const pattern of patterns) {
      const m = source.match(pattern);
      if (m?.[1]?.trim()) {
        const cleaned = sanitizeEmailText(m[1], limits.company).replace(/[.,!]+$/, "").trim();
        if (cleaned.length >= 2) return cleaned;
      }
    }
  }
  if (fromDomain && !GENERIC_DOMAINS.has(fromDomain)) {
    const parent = fromDomain.split(".").slice(-2).join(".");
    if (!GENERIC_DOMAINS.has(parent)) return titleCaseDomain(fromDomain).slice(0, limits.company);
  }
  return "";
}

function extractRole(subject, body) {
  const patterns = [
    /\b(?:for the|for our|position[:\s]+|role[:\s]+)\s*([A-Za-z0-9/+.# -]{3,60}?)\s*(?:position|role|at\b|with\b|[-–|.,\n]|$)/i,
    /\b(?:application for|interview for|offer for)\s+([A-Za-z0-9/+.# -]{3,60}?)(?:\s+(?:at|with)\b|\s*[-–|.,\n]|$)/i,
  ];
  for (const source of [subject, body]) {
    for (const pattern of patterns) {
      const m = source.match(pattern);
      if (m?.[1]?.trim()) {
        const cleaned = sanitizeEmailText(m[1], limits.role)
          .replace(/^(?:the|a|an)\s+/i, "")
          .replace(/[.,!]+$/, "")
          .trim();
        if (cleaned.length >= 3) return cleaned;
      }
    }
  }
  return "";
}

function categoryFor(text, stage, reason) {
  if (reason === "Rejected" && /application|job|interview|candidate|position|recruitment|hiring|shortlist/i.test(text)) return "Rejection";
  if (/\b(interview.{0,50}(reschedul|moved|postpon)|reschedul\w*.{0,40}interview)/i.test(text)) return "Interview rescheduled";
  if (/\b(document verification|verify your documents|submit (your )?(academic )?documents)\b/i.test(text)) return "Document verification";
  if (/\b((placement|campus|recruitment|drive).{0,60}regist|registration (reminder|deadline|closes)|register for.{0,30}drive)/i.test(text)) return "Registration reminder";
  if (/\b(assessment|coding test|aptitude test)\b/i.test(text)) return "Assessment invitation";
  if (/\bshortlist(ed|ing)?\b/i.test(text)) return "Shortlisted";
  if (/\b(interview|interviewing)\b/i.test(text)) return "Interview invitation";
  if (/\b(offer letter|job offer|employment offer|offer from)\b/i.test(text) || stage === "Offer") return "Offer letter";
  if (/\b(application|applying|candidacy|candidate|position|recruitment|hiring|job|vacancy|resume)\b/i.test(text)) {
    if (reason === "Rejected") return "Rejection";
    return stage === "Applied" ? "Application confirmation" : "Recruitment update";
  }
  return null;
}

export function extractApplicationUpdate(rawMessage) {
  const safeSubject = sanitizeEmailText(rawMessage?.subject || "", 160);
  const safeBody = sanitizeEmailText(rawMessage?.textBody || "", 4000);
  const fromDomain = extractFromDomain(rawMessage?.from || "");
  const combined = `${safeSubject}\n${safeBody}`;

  const company = extractCompany(safeSubject, safeBody, fromDomain);
  const role = extractRole(safeSubject, safeBody);
  let { stage, closedReason, confidence } = detectStage(combined);
  const category = categoryFor(combined, stage, closedReason);
  if (confidence === "low") {
    if (category?.startsWith("Interview")) stage = "Interview";
    if (["Assessment invitation","Shortlisted"].includes(category)) stage = "Screening";
    if (category === "Offer letter") stage = "Offer";
  }
  const requisitionId = extractRequisitionId(combined);
  const { interviewDate, interviewTime } =
    stage === "Interview" || stage === "Screening"
      ? extractInterviewDateTime(combined)
      : { interviewDate: "", interviewTime: "" };

  return {
    extracted: {
      company: company.slice(0, limits.company),
      role: role.slice(0, limits.role),
      stage: stages.includes(stage) ? stage : "Applied",
      closedReason,
      interviewDate,
      interviewTime,
      ...(category === "Registration reminder" && { deadline: extractInterviewDateTime(combined).interviewDate }),
      requisitionId,
      confidence,
    },
    // Minimized retained metadata: NO full body, NO raw HTML, NO attachments, only a bounded sender and preview.
    mailMeta: {
      category,
      sender: sanitizeEmailText((rawMessage?.from || "").replace(/[<>]/g, " "), 160),
      unread: rawMessage?.unread ?? null,
      fromDomain,
      subjectPreview: safeSubject.slice(0, 120),
      snippet: safeBody.slice(0, 200),
      receivedAt: rawMessage?.date instanceof Date && !Number.isNaN(+rawMessage.date)
        ? rawMessage.date
        : new Date(),
    },
  };
}

export function matchApplications(apps, extracted) {
  const reqNorm = normalizeTokenText(extracted?.requisitionId);
  const companyNorm = normalizeTokenText(extracted?.company);
  const companyTokens = tokenSet(extracted?.company);
  const roleNorm = normalizeTokenText(extracted?.role);
  const roleTokens = tokenSet(extracted?.role);

  const scored = [];
  for (const app of apps) {
    let score = 0;
    const reasons = [];

    const appReq = normalizeTokenText(app.requisitionId);
    if (reqNorm && appReq && reqNorm === appReq) {
      score += 100;
      reasons.push("Matching requisition ID");
    }

    const appCompany = normalizeTokenText(app.company);
    if (companyNorm && appCompany) {
      if (companyNorm === appCompany) {
        score += 50;
        reasons.push("Exact company match");
      } else if (companyNorm.includes(appCompany) || appCompany.includes(companyNorm)) {
        score += 35;
        reasons.push("Company name overlap");
      } else {
        const overlap = [...companyTokens].filter((t) => tokenSet(app.company).has(t)).length;
        if (overlap > 0) {
          score += 20;
          reasons.push("Partial company match");
        }
      }
    }

    const appRole = normalizeTokenText(app.role);
    if (roleNorm && appRole) {
      if (roleNorm === appRole) {
        score += 40;
        reasons.push("Exact role match");
      } else {
        const appRoleTokens = tokenSet(app.role);
        const overlap = [...roleTokens].filter((t) => appRoleTokens.has(t)).length;
        if (overlap > 0) {
          score += Math.min(30, overlap * 15);
          reasons.push("Role keyword match");
        }
      }
    }

    if (score >= 25) {
      scored.push({
        applicationId: app._id,
        company: app.company,
        role: app.role,
        stage: app.stage,
        version: app.version ?? 0,
        score,
        reasons,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 5);
  if (!top.length) {
    return { matchStatus: "unmatched", suggestedApplicationId: null, matchCandidates: [] };
  }
  const second = top[1];
  if (top[0].score >= 50 && (!second || top[0].score - second.score >= 20)) {
    return {
      matchStatus: "matched",
      suggestedApplicationId: top[0].applicationId,
      matchCandidates: top,
    };
  }
  return {
    matchStatus: "ambiguous",
    suggestedApplicationId: null,
    matchCandidates: top,
  };
}
