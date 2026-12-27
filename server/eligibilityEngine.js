export const ALLOWED_SCALES = [4, 10, 100];

const STATUS_LABEL = {
  eligible: "Eligible",
  ineligible: "Ineligible",
  needs_verification: "Needs verification",
  not_required: "Not restricted",
};

function normText(value) {
  return String(value ?? "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

function normQualification(value) {
  return normText(value).replace(/[.\-_/()]/g, "").replace(/\s+/g, "");
}

function cleanStringList(input, { maxItems, maxLength, label }) {
  if (input === undefined || input === null || input === "") return { value: [] };
  const raw = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",")
      : null;
  if (!raw) return { error: `${label} must be a list or comma-separated string.` };
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string") return { error: `Each entry in ${label.toLowerCase()} must be text.` };
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxLength) return { error: `Each entry in ${label.toLowerCase()} must be ${maxLength} characters or fewer.` };
    const key = normText(trimmed);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  if (out.length > maxItems) return { error: `Enter at most ${maxItems} entries for ${label.toLowerCase()}.` };
  return { value: out };
}

export function validateEligibilityRule(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { error: "Provide eligibility rule criteria." };
  }

  let minCgpa = null;
  let cgpaScale = null;
  if (input.minCgpa !== null && input.minCgpa !== undefined && input.minCgpa !== "") {
    const num = Number(input.minCgpa);
    const scale = Number(input.cgpaScale ?? 10);
    if (!ALLOWED_SCALES.includes(scale)) {
      return { error: "CGPA scale must be 4, 10, or 100." };
    }
    if (!Number.isFinite(num) || num < 0 || num > scale) {
      return { error: `Minimum CGPA must be between 0 and ${scale}.` };
    }
    minCgpa = Math.round(num * 1000) / 1000;
    cgpaScale = scale;
  } else if (input.cgpaScale !== null && input.cgpaScale !== undefined && input.cgpaScale !== "") {
    const scale = Number(input.cgpaScale);
    if (!ALLOWED_SCALES.includes(scale)) {
      return { error: "CGPA scale must be 4, 10, or 100." };
    }
    cgpaScale = scale;
  }

  let maxBacklogs = null;
  if (input.maxBacklogs !== null && input.maxBacklogs !== undefined && input.maxBacklogs !== "") {
    const num = Number(input.maxBacklogs);
    if (!Number.isInteger(num) || num < 0 || num > 100) {
      return { error: "Maximum backlogs must be a whole number from 0 to 100." };
    }
    maxBacklogs = num;
  }

  const branchesRes = cleanStringList(input.branches, { maxItems: 30, maxLength: 60, label: "Branches" });
  if (branchesRes.error) return { error: branchesRes.error };

  let graduationYears = [];
  if (input.graduationYears !== undefined && input.graduationYears !== null && input.graduationYears !== "") {
    const raw = Array.isArray(input.graduationYears)
      ? input.graduationYears
      : typeof input.graduationYears === "string"
        ? input.graduationYears.split(",").map((s) => s.trim()).filter(Boolean)
        : [input.graduationYears];
    const seen = new Set();
    for (const item of raw) {
      const yr = Number(item);
      if (!Number.isInteger(yr) || yr < 1950 || yr > 2100) {
        return { error: "Graduation years must be whole years between 1950 and 2100." };
      }
      if (!seen.has(yr)) {
        seen.add(yr);
        graduationYears.push(yr);
      }
    }
    if (graduationYears.length > 20) {
      return { error: "Enter at most 20 graduation years." };
    }
    graduationYears.sort((a, b) => a - b);
  }

  const qualRes = cleanStringList(input.qualifications, { maxItems: 20, maxLength: 60, label: "Qualifications" });
  if (qualRes.error) return { error: qualRes.error };

  return {
    value: {
      minCgpa,
      cgpaScale: minCgpa !== null ? cgpaScale : (cgpaScale ?? 10),
      maxBacklogs,
      branches: branchesRes.value,
      graduationYears,
      qualifications: qualRes.value,
    },
  };
}

export function validateVerifiedAcademic(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { error: "Provide verified academic details." };
  }
  let cgpaScale = null;
  if (input.cgpaScale !== null && input.cgpaScale !== undefined && input.cgpaScale !== "") {
    const s = Number(input.cgpaScale);
    if (!ALLOWED_SCALES.includes(s)) return { error: "CGPA scale must be 4, 10, or 100." };
    cgpaScale = s;
  }
  let cgpa = null;
  if (input.cgpa !== null && input.cgpa !== undefined && input.cgpa !== "") {
    const c = Number(input.cgpa);
    if (!Number.isFinite(c) || c < 0) return { error: "CGPA must be zero or greater." };
    if (cgpaScale !== null && c > cgpaScale) return { error: `CGPA cannot exceed scale (${cgpaScale}).` };
    if (cgpaScale === null && c > 100) return { error: "CGPA cannot exceed 100." };
    cgpa = Math.round(c * 1000) / 1000;
  }
  let backlogCount = null;
  if (input.backlogCount !== null && input.backlogCount !== undefined && input.backlogCount !== "") {
    const b = Number(input.backlogCount);
    if (!Number.isInteger(b) || b < 0 || b > 100) return { error: "Backlog count must be a whole number from 0 to 100." };
    backlogCount = b;
  }
  const branch = typeof input.branch === "string" && input.branch.trim() ? input.branch.trim().slice(0, 60) : null;
  let graduationYear = null;
  if (input.graduationYear !== null && input.graduationYear !== undefined && input.graduationYear !== "") {
    const y = Number(input.graduationYear);
    if (!Number.isInteger(y) || y < 1950 || y > 2100) return { error: "Graduation year must be between 1950 and 2100." };
    graduationYear = y;
  }
  const qualification = typeof input.qualification === "string" && input.qualification.trim()
    ? input.qualification.trim().slice(0, 60)
    : null;

  return { value: { cgpa, cgpaScale, backlogCount, branch, graduationYear, qualification } };
}

function parseLegacyVerifiedRecords(records) {
  const out = {};
  if (!Array.isArray(records)) return out;
  for (const rec of records) {
    if (!rec || typeof rec !== "object") continue;
    const label = normText(rec.label);
    if (label === "cgpa") {
      const n = Number(rec.value);
      if (Number.isFinite(n) && n >= 0) out.cgpa = n;
      if (ALLOWED_SCALES.includes(Number(rec.scale))) out.cgpaScale = Number(rec.scale);
    } else if (label === "cgpa scale" || label === "scale") {
      const s = Number(rec.value);
      if (ALLOWED_SCALES.includes(s)) out.cgpaScale = s;
    } else if (label === "backlogs" || label === "backlog count") {
      const b = Number(rec.value);
      if (Number.isInteger(b) && b >= 0 && b <= 100) out.backlogCount = b;
    } else if (label === "branch" && typeof rec.value === "string" && rec.value.trim()) {
      out.branch = rec.value.trim();
    } else if ((label === "graduation year" || label === "batch") && Number.isInteger(Number(rec.value))) {
      out.graduationYear = Number(rec.value);
    } else if ((label === "qualification" || label === "degree") && typeof rec.value === "string" && rec.value.trim()) {
      out.qualification = rec.value.trim();
    }
  }
  return out;
}

export function extractStudentAcademicData(user = {}, membership = null) {
  const profile = user?.profile || {};
  const legacyVerified = parseLegacyVerifiedRecords(user?.verifiedRecords);
  const officerVerified = membership?.verifiedAcademic && typeof membership.verifiedAcademic === "object"
    ? membership.verifiedAcademic
    : {};

  // Officer institution-verified fields take precedence over legacy user.verifiedRecords.
  const pickVerified = (field) => {
    if (officerVerified[field] !== undefined && officerVerified[field] !== null) return officerVerified[field];
    if (legacyVerified[field] !== undefined && legacyVerified[field] !== null) return legacyVerified[field];
    return null;
  };

  return {
    verified: {
      cgpa: pickVerified("cgpa"),
      cgpaScale: pickVerified("cgpaScale"),
      backlogCount: pickVerified("backlogCount"),
      branch: pickVerified("branch"),
      graduationYear: pickVerified("graduationYear"),
      qualification: pickVerified("qualification"),
      verifiedAt: officerVerified.verifiedAt || null,
    },
    selfReported: {
      cgpa: typeof profile.cgpa === "number" && Number.isFinite(profile.cgpa) ? profile.cgpa : null,
      cgpaScale: ALLOWED_SCALES.includes(profile.cgpaScale) ? profile.cgpaScale : null,
      backlogCount: Number.isInteger(profile.backlogCount) ? profile.backlogCount : null,
      branch: typeof profile.branch === "string" && profile.branch.trim() ? profile.branch.trim() : null,
      graduationYear: Number.isInteger(profile.graduationYear) ? profile.graduationYear : null,
      qualification: typeof profile.qualification === "string" && profile.qualification.trim()
        ? profile.qualification.trim()
        : null,
    },
  };
}

export function evaluateEligibilityRule(rule, academicData) {
  const normalizedRule = {
    minCgpa: rule?.minCgpa ?? null,
    cgpaScale: rule?.cgpaScale ?? 10,
    maxBacklogs: rule?.maxBacklogs ?? null,
    branches: Array.isArray(rule?.branches) ? rule.branches : [],
    graduationYears: Array.isArray(rule?.graduationYears) ? rule.graduationYears : [],
    qualifications: Array.isArray(rule?.qualifications) ? rule.qualifications : [],
  };

  const verified = academicData?.verified || {};
  const selfReported = academicData?.selfReported || {};
  const criteria = [];

  // 1. Minimum CGPA & Scale (no silent conversion between incompatible scales)
  if (normalizedRule.minCgpa === null) {
    criteria.push({
      criterion: "cgpa",
      label: "Minimum CGPA",
      required: "Any",
      value: verified.cgpa !== null ? `${verified.cgpa}/${verified.cgpaScale ?? "?"}` : (selfReported.cgpa !== null ? `${selfReported.cgpa}/${selfReported.cgpaScale ?? "?"}` : null),
      source: verified.cgpa !== null ? "verified" : (selfReported.cgpa !== null ? "self_reported" : "missing"),
      status: "not_required",
      reason: "No minimum CGPA restriction is set for this drive.",
    });
  } else {
    const reqText = `${normalizedRule.minCgpa}/${normalizedRule.cgpaScale}`;
    if (verified.cgpa !== null && verified.cgpa !== undefined) {
      if (verified.cgpaScale === null || verified.cgpaScale === undefined) {
        criteria.push({
          criterion: "cgpa",
          label: "Minimum CGPA",
          required: reqText,
          value: `${verified.cgpa} (scale missing)`,
          source: "verified",
          status: "needs_verification",
          reason: `Verified CGPA (${verified.cgpa}) is missing its scale. Expected /${normalizedRule.cgpaScale}.`,
        });
      } else if (verified.cgpaScale !== normalizedRule.cgpaScale) {
        criteria.push({
          criterion: "cgpa",
          label: "Minimum CGPA",
          required: reqText,
          value: `${verified.cgpa}/${verified.cgpaScale}`,
          source: "verified",
          status: "needs_verification",
          reason: `Incompatible CGPA scale: verified ${verified.cgpa}/${verified.cgpaScale}, rule requires /${normalizedRule.cgpaScale}. Manual conversion/verification required.`,
        });
      } else if (verified.cgpa + 1e-9 >= normalizedRule.minCgpa) {
        criteria.push({
          criterion: "cgpa",
          label: "Minimum CGPA",
          required: reqText,
          value: `${verified.cgpa}/${verified.cgpaScale}`,
          source: "verified",
          status: "eligible",
          reason: `Verified CGPA ${verified.cgpa}/${verified.cgpaScale} meets minimum ${reqText}.`,
        });
      } else {
        criteria.push({
          criterion: "cgpa",
          label: "Minimum CGPA",
          required: reqText,
          value: `${verified.cgpa}/${verified.cgpaScale}`,
          source: "verified",
          status: "ineligible",
          reason: `Verified CGPA ${verified.cgpa}/${verified.cgpaScale} is below minimum ${reqText}.`,
        });
      }
    } else if (selfReported.cgpa !== null && selfReported.cgpa !== undefined) {
      const srScale = selfReported.cgpaScale;
      if (srScale === null || srScale === undefined) {
        criteria.push({
          criterion: "cgpa",
          label: "Minimum CGPA",
          required: reqText,
          value: `${selfReported.cgpa} (scale missing)`,
          source: "self_reported",
          status: "needs_verification",
          reason: `Self-reported CGPA (${selfReported.cgpa}) is unverified and missing its scale.`,
        });
      } else if (srScale !== normalizedRule.cgpaScale) {
        criteria.push({
          criterion: "cgpa",
          label: "Minimum CGPA",
          required: reqText,
          value: `${selfReported.cgpa}/${srScale}`,
          source: "self_reported",
          status: "needs_verification",
          reason: `Incompatible CGPA scale: self-reported ${selfReported.cgpa}/${srScale}, rule requires /${normalizedRule.cgpaScale}. Record is also unverified.`,
        });
      } else if (selfReported.cgpa + 1e-9 < normalizedRule.minCgpa) {
        criteria.push({
          criterion: "cgpa",
          label: "Minimum CGPA",
          required: reqText,
          value: `${selfReported.cgpa}/${srScale}`,
          source: "self_reported",
          status: "ineligible",
          reason: `Self-reported CGPA ${selfReported.cgpa}/${srScale} is below minimum ${reqText}.`,
        });
      } else {
        criteria.push({
          criterion: "cgpa",
          label: "Minimum CGPA",
          required: reqText,
          value: `${selfReported.cgpa}/${srScale}`,
          source: "self_reported",
          status: "needs_verification",
          reason: `Self-reported CGPA ${selfReported.cgpa}/${srScale} meets minimum ${reqText}, but requires officer verification.`,
        });
      }
    } else {
      criteria.push({
        criterion: "cgpa",
        label: "Minimum CGPA",
        required: reqText,
        value: null,
        source: "missing",
        status: "needs_verification",
        reason: `CGPA is missing. Provide and verify a CGPA on the /${normalizedRule.cgpaScale} scale.`,
      });
    }
  }

  // 2. Maximum Backlogs
  if (normalizedRule.maxBacklogs === null) {
    criteria.push({
      criterion: "backlogs",
      label: "Maximum backlogs",
      required: "Any",
      value: verified.backlogCount ?? selfReported.backlogCount ?? null,
      source: verified.backlogCount !== null && verified.backlogCount !== undefined ? "verified" : (selfReported.backlogCount !== null && selfReported.backlogCount !== undefined ? "self_reported" : "missing"),
      status: "not_required",
      reason: "No backlog limit is set for this drive.",
    });
  } else {
    const reqText = `≤ ${normalizedRule.maxBacklogs}`;
    if (verified.backlogCount !== null && verified.backlogCount !== undefined) {
      if (verified.backlogCount <= normalizedRule.maxBacklogs) {
        criteria.push({
          criterion: "backlogs",
          label: "Maximum backlogs",
          required: reqText,
          value: verified.backlogCount,
          source: "verified",
          status: "eligible",
          reason: `Verified backlog count (${verified.backlogCount}) is within maximum (${normalizedRule.maxBacklogs}).`,
        });
      } else {
        criteria.push({
          criterion: "backlogs",
          label: "Maximum backlogs",
          required: reqText,
          value: verified.backlogCount,
          source: "verified",
          status: "ineligible",
          reason: `Verified backlog count (${verified.backlogCount}) exceeds maximum (${normalizedRule.maxBacklogs}).`,
        });
      }
    } else if (selfReported.backlogCount !== null && selfReported.backlogCount !== undefined) {
      if (selfReported.backlogCount > normalizedRule.maxBacklogs) {
        criteria.push({
          criterion: "backlogs",
          label: "Maximum backlogs",
          required: reqText,
          value: selfReported.backlogCount,
          source: "self_reported",
          status: "ineligible",
          reason: `Self-reported backlog count (${selfReported.backlogCount}) exceeds maximum (${normalizedRule.maxBacklogs}).`,
        });
      } else {
        criteria.push({
          criterion: "backlogs",
          label: "Maximum backlogs",
          required: reqText,
          value: selfReported.backlogCount,
          source: "self_reported",
          status: "needs_verification",
          reason: `Self-reported backlog count (${selfReported.backlogCount}) is within maximum (${normalizedRule.maxBacklogs}), but requires officer verification.`,
        });
      }
    } else {
      criteria.push({
        criterion: "backlogs",
        label: "Maximum backlogs",
        required: reqText,
        value: null,
        source: "missing",
        status: "needs_verification",
        reason: "Backlog count is missing and needs verification.",
      });
    }
  }

  // 3. Branch
  if (!normalizedRule.branches.length) {
    criteria.push({
      criterion: "branch",
      label: "Branch",
      required: "Any",
      value: verified.branch ?? selfReported.branch ?? null,
      source: verified.branch ? "verified" : (selfReported.branch ? "self_reported" : "missing"),
      status: "not_required",
      reason: "All branches are allowed for this drive.",
    });
  } else {
    const allowedSet = new Set(normalizedRule.branches.map(normText));
    const reqText = normalizedRule.branches.join(", ");
    if (verified.branch) {
      const ok = allowedSet.has(normText(verified.branch));
      criteria.push({
        criterion: "branch",
        label: "Branch",
        required: reqText,
        value: verified.branch,
        source: "verified",
        status: ok ? "eligible" : "ineligible",
        reason: ok
          ? `Verified branch (${verified.branch}) is in allowed branches (${reqText}).`
          : `Verified branch (${verified.branch}) is not in allowed branches (${reqText}).`,
      });
    } else if (selfReported.branch) {
      const ok = allowedSet.has(normText(selfReported.branch));
      criteria.push({
        criterion: "branch",
        label: "Branch",
        required: reqText,
        value: selfReported.branch,
        source: "self_reported",
        status: ok ? "needs_verification" : "ineligible",
        reason: ok
          ? `Self-reported branch (${selfReported.branch}) matches allowed branches, but requires officer verification.`
          : `Self-reported branch (${selfReported.branch}) is not in allowed branches (${reqText}).`,
      });
    } else {
      criteria.push({
        criterion: "branch",
        label: "Branch",
        required: reqText,
        value: null,
        source: "missing",
        status: "needs_verification",
        reason: `Branch is missing. Allowed branches: ${reqText}.`,
      });
    }
  }

  // 4. Graduation Year
  if (!normalizedRule.graduationYears.length) {
    criteria.push({
      criterion: "graduationYear",
      label: "Graduation year",
      required: "Any",
      value: verified.graduationYear ?? selfReported.graduationYear ?? null,
      source: verified.graduationYear !== null && verified.graduationYear !== undefined ? "verified" : (selfReported.graduationYear !== null && selfReported.graduationYear !== undefined ? "self_reported" : "missing"),
      status: "not_required",
      reason: "All graduation years are allowed for this drive.",
    });
  } else {
    const reqText = normalizedRule.graduationYears.join(", ");
    if (verified.graduationYear !== null && verified.graduationYear !== undefined) {
      const ok = normalizedRule.graduationYears.includes(verified.graduationYear);
      criteria.push({
        criterion: "graduationYear",
        label: "Graduation year",
        required: reqText,
        value: verified.graduationYear,
        source: "verified",
        status: ok ? "eligible" : "ineligible",
        reason: ok
          ? `Verified graduation year (${verified.graduationYear}) matches ${reqText}.`
          : `Verified graduation year (${verified.graduationYear}) is not in ${reqText}.`,
      });
    } else if (selfReported.graduationYear !== null && selfReported.graduationYear !== undefined) {
      const ok = normalizedRule.graduationYears.includes(selfReported.graduationYear);
      criteria.push({
        criterion: "graduationYear",
        label: "Graduation year",
        required: reqText,
        value: selfReported.graduationYear,
        source: "self_reported",
        status: ok ? "needs_verification" : "ineligible",
        reason: ok
          ? `Self-reported graduation year (${selfReported.graduationYear}) matches ${reqText}, but requires officer verification.`
          : `Self-reported graduation year (${selfReported.graduationYear}) is not in ${reqText}.`,
      });
    } else {
      criteria.push({
        criterion: "graduationYear",
        label: "Graduation year",
        required: reqText,
        value: null,
        source: "missing",
        status: "needs_verification",
        reason: `Graduation year is missing. Allowed: ${reqText}.`,
      });
    }
  }

  // 5. Qualification
  if (!normalizedRule.qualifications.length) {
    criteria.push({
      criterion: "qualification",
      label: "Qualification",
      required: "Any",
      value: verified.qualification ?? selfReported.qualification ?? null,
      source: verified.qualification ? "verified" : (selfReported.qualification ? "self_reported" : "missing"),
      status: "not_required",
      reason: "All qualifications are allowed for this drive.",
    });
  } else {
    const allowedSet = new Set(normalizedRule.qualifications.map(normQualification));
    const reqText = normalizedRule.qualifications.join(", ");
    if (verified.qualification) {
      const ok = allowedSet.has(normQualification(verified.qualification));
      criteria.push({
        criterion: "qualification",
        label: "Qualification",
        required: reqText,
        value: verified.qualification,
        source: "verified",
        status: ok ? "eligible" : "ineligible",
        reason: ok
          ? `Verified qualification (${verified.qualification}) matches ${reqText}.`
          : `Verified qualification (${verified.qualification}) is not in ${reqText}.`,
      });
    } else if (selfReported.qualification) {
      const ok = allowedSet.has(normQualification(selfReported.qualification));
      criteria.push({
        criterion: "qualification",
        label: "Qualification",
        required: reqText,
        value: selfReported.qualification,
        source: "self_reported",
        status: ok ? "needs_verification" : "ineligible",
        reason: ok
          ? `Self-reported qualification (${selfReported.qualification}) matches ${reqText}, but requires officer verification.`
          : `Self-reported qualification (${selfReported.qualification}) is not in ${reqText}.`,
      });
    } else {
      criteria.push({
        criterion: "qualification",
        label: "Qualification",
        required: reqText,
        value: null,
        source: "missing",
        status: "needs_verification",
        reason: `Qualification is missing. Allowed: ${reqText}.`,
      });
    }
  }

  let status = "eligible";
  if (criteria.some((c) => c.status === "ineligible")) status = "ineligible";
  else if (criteria.some((c) => c.status === "needs_verification")) status = "needs_verification";

  const reasons = criteria
    .filter((c) => c.status === "ineligible" || c.status === "needs_verification")
    .map((c) => c.reason);

  return {
    status,
    statusLabel: STATUS_LABEL[status],
    criteria,
    reasons,
    dataSummary: {
      verified,
      selfReported,
    },
  };
}
