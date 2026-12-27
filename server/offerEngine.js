export const OFFER_WEIGHT_KEYS = [
  "fixedPay",
  "annualCtc",
  "monthlyTakeHome",
  "relocation",
  "workMode",
  "bond",
];

export const DEFAULT_OFFER_WEIGHTS = {
  fixedPay: 30,
  annualCtc: 20,
  monthlyTakeHome: 15,
  relocation: 15,
  workMode: 10,
  bond: 10,
};

const WORK_MODE_SCORE = {
  remote: 1,
  hybrid: 0.7,
  any: 0.5,
  onsite: 0.3,
};

const round1 = (n) => Math.round(n * 10) / 10;

export function validateOfferWeights(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { error: "Provide comparison weights." };
  }
  const keys = Object.keys(input);
  if (keys.some((k) => !OFFER_WEIGHT_KEYS.includes(k)) || OFFER_WEIGHT_KEYS.some((k) => !(k in input))) {
    return { error: "Provide all 6 weights: fixedPay, annualCtc, monthlyTakeHome, relocation, workMode, bond." };
  }
  const weights = {};
  let sum = 0;
  for (const key of OFFER_WEIGHT_KEYS) {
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

function higherIsBetter(value, maxVal) {
  if (value === null || value === undefined) return null;
  if (maxVal <= 0) return 1;
  return Math.max(0, Math.min(1, value / maxVal));
}

function lowerIsBetter(value, maxVal) {
  if (value === null || value === undefined) return null;
  if (maxVal <= 0) return 1;
  return Math.max(0, Math.min(1, 1 - value / maxVal));
}

export function compareOffers(offers = [], weights = DEFAULT_OFFER_WEIGHTS) {
  if (!offers.length) return [];

  const maxFixed = Math.max(0, ...offers.map((o) => o.fixedPay ?? 0));
  const maxCtc = Math.max(0, ...offers.map((o) => o.annualCtc ?? 0));
  const maxTakeHome = Math.max(0, ...offers.map((o) => o.monthlyTakeHome ?? 0));
  const maxRelocCost = Math.max(
    0,
    ...offers.map((o) => (o.requiresRelocation ? (o.relocationCost ?? 0) : 0)),
  );
  const maxBond = Math.max(0, ...offers.map((o) => o.bondMonths ?? 0));

  const scored = offers.map((offer) => {
    const missingFields = [];
    const contributions = {};

    // Higher is better (NEVER infer monthlyTakeHome from annualCtc!)
    const fixedRatio = higherIsBetter(offer.fixedPay, maxFixed);
    if (fixedRatio === null) missingFields.push("fixedPay");
    contributions.fixedPay = {
      normalized: fixedRatio !== null ? round1(fixedRatio * 100) : null,
      weight: weights.fixedPay,
      points: fixedRatio !== null ? round1(fixedRatio * weights.fixedPay) : 0,
    };

    const ctcRatio = higherIsBetter(offer.annualCtc, maxCtc);
    if (ctcRatio === null) missingFields.push("annualCtc");
    contributions.annualCtc = {
      normalized: ctcRatio !== null ? round1(ctcRatio * 100) : null,
      weight: weights.annualCtc,
      points: ctcRatio !== null ? round1(ctcRatio * weights.annualCtc) : 0,
    };

    const takeHomeRatio = higherIsBetter(offer.monthlyTakeHome, maxTakeHome);
    if (takeHomeRatio === null) missingFields.push("monthlyTakeHome");
    contributions.monthlyTakeHome = {
      normalized: takeHomeRatio !== null ? round1(takeHomeRatio * 100) : null,
      weight: weights.monthlyTakeHome,
      points: takeHomeRatio !== null ? round1(takeHomeRatio * weights.monthlyTakeHome) : 0,
    };

    // Relocation: local (no relocation) scores 1.0; relocation with unknown cost flagged as missing
    let relocRatio;
    if (!offer.requiresRelocation) {
      relocRatio = 1;
    } else if (offer.relocationCost === null || offer.relocationCost === undefined) {
      relocRatio = null;
      missingFields.push("relocationCost");
    } else {
      relocRatio = maxRelocCost > 0 ? lowerIsBetter(offer.relocationCost, maxRelocCost) : 0.5;
    }
    contributions.relocation = {
      normalized: relocRatio !== null ? round1(relocRatio * 100) : null,
      weight: weights.relocation,
      points: relocRatio !== null ? round1(relocRatio * weights.relocation) : 0,
    };

    // Work mode
    const modeRatio = WORK_MODE_SCORE[offer.workMode] ?? 0.5;
    contributions.workMode = {
      normalized: round1(modeRatio * 100),
      weight: weights.workMode,
      points: round1(modeRatio * weights.workMode),
    };

    // Bond duration (shorter/zero bond is better)
    let bondRatio;
    if (offer.bondMonths === null || offer.bondMonths === undefined) {
      bondRatio = null;
      missingFields.push("bondMonths");
    } else if (offer.bondMonths === 0) {
      bondRatio = 1;
    } else {
      bondRatio = lowerIsBetter(offer.bondMonths, maxBond);
    }
    contributions.bond = {
      normalized: bondRatio !== null ? round1(bondRatio * 100) : null,
      weight: weights.bond,
      points: bondRatio !== null ? round1(bondRatio * weights.bond) : 0,
    };

    if (!offer.acceptanceDeadline) missingFields.push("acceptanceDeadline");
    if (offer.workDaysPerWeek === null || offer.workDaysPerWeek === undefined) missingFields.push("workDaysPerWeek");

    const totalScore = round1(
      Object.values(contributions).reduce((sum, c) => sum + c.points, 0),
    );

    const netFirstYearCtc =
      offer.annualCtc !== null && offer.annualCtc !== undefined
        ? offer.requiresRelocation
          ? offer.relocationCost !== null && offer.relocationCost !== undefined
            ? Math.max(0, offer.annualCtc - offer.relocationCost)
            : null
          : offer.annualCtc
        : null;

    return {
      offerId: String(offer._id || offer.id),
      company: offer.company,
      role: offer.role,
      totalScore,
      netFirstYearCtc,
      contributions,
      missingFields,
    };
  });

  scored.sort(
    (a, b) =>
      b.totalScore - a.totalScore ||
      a.company.toLowerCase().localeCompare(b.company.toLowerCase()) ||
      a.role.toLowerCase().localeCompare(b.role.toLowerCase()) ||
      a.offerId.localeCompare(b.offerId),
  );

  // Preserve exact ties with competition ranking (1, 1, 3...)
  let prevScore = null;
  let prevRank = 0;
  return scored.map((entry, idx) => {
    const rank = entry.totalScore === prevScore ? prevRank : idx + 1;
    prevScore = entry.totalScore;
    prevRank = rank;
    return { ...entry, rank };
  });
}
