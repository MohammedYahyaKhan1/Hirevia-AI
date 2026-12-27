// Pure extractor usable both in the browser active tab and in Node unit tests.
export function extractFromStructuredData(jsonBlocks, pageUrl = "") {
  const candidates = [];
  for (const raw of jsonBlocks || []) {
    try {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (Array.isArray(parsed)) candidates.push(...parsed);
      else if (parsed && Array.isArray(parsed["@graph"])) candidates.push(...parsed["@graph"]);
      else if (parsed) candidates.push(parsed);
    } catch {
      // Ignore malformed JSON-LD blocks.
    }
  }

  const job = candidates.find((item) => {
    const type = item?.["@type"];
    return type === "JobPosting" || (Array.isArray(type) && type.includes("JobPosting"));
  });
  if (!job) return null;

  const org = job.hiringOrganization;
  const company = typeof org === "string" ? org : (org?.name || "");
  const role = job.title || "";
  const locObj = Array.isArray(job.jobLocation) ? job.jobLocation[0] : job.jobLocation;
  const addr = locObj?.address;
  const location = typeof addr === "string"
    ? addr
    : [addr?.addressLocality, addr?.addressRegion].filter(Boolean).join(", ");
  const remoteCue = String(job.jobLocationType || "").toLowerCase();
  const workMode = remoteCue.includes("telecommute") || remoteCue.includes("remote") ? "remote" : "any";
  const reqId = typeof job.identifier === "string"
    ? job.identifier
    : (job.identifier?.value || "");

  const salaryVal = job.baseSalary?.value;
  let salaryMin = "";
  let salaryMax = "";
  if (salaryVal && typeof salaryVal === "object") {
    salaryMin = salaryVal.minValue ?? salaryVal.value ?? "";
    salaryMax = salaryVal.maxValue ?? salaryVal.value ?? "";
  }

  return {
    supported: true,
    source: "JobPosting",
    company: String(company || "").trim(),
    role: String(role || "").trim(),
    location: String(location || "").trim(),
    workMode,
    requisitionId: String(reqId || "").trim(),
    sourceUrl: String(job.url || pageUrl || "").trim(),
    salaryMin: salaryMin !== "" ? String(salaryMin) : "",
    salaryMax: salaryMax !== "" ? String(salaryMax) : "",
    eligibility: "",
    notes: "",
  };
}

export function extractFromPageSnapshot({ url = "", jsonLdBlocks = [], h1 = "", ogTitle = "", siteName = "" } = {}) {
  if (!/^https?:\/\//i.test(url)) {
    return {
      supported: false,
      reason: "This page protocol is unsupported. Enter job details manually below.",
      company: "",
      role: "",
      location: "",
      workMode: "any",
      requisitionId: "",
      sourceUrl: "",
      salaryMin: "",
      salaryMax: "",
      eligibility: "",
      notes: "",
    };
  }

  const structured = extractFromStructuredData(jsonLdBlocks, url);
  if (structured) return structured;

  const heading = String(h1 || ogTitle || "").trim();
  if (!heading) {
    return {
      supported: false,
      reason: "No JobPosting structured data or visible job title found. Enter fields manually.",
      company: "",
      role: "",
      location: "",
      workMode: "any",
      requisitionId: "",
      sourceUrl: url,
      salaryMin: "",
      salaryMax: "",
      eligibility: "",
      notes: "",
    };
  }

  let role = heading;
  let company = String(siteName || "").trim();
  const atMatch = heading.match(/^(.+?)\s+(?:at|—|-|\|)\s+(.+)$/i);
  if (atMatch) {
    role = atMatch[1].trim();
    if (!company) company = atMatch[2].trim();
  }

  return {
    supported: true,
    source: "visible-text",
    company,
    role,
    location: "",
    workMode: "any",
    requisitionId: "",
    sourceUrl: url,
    salaryMin: "",
    salaryMax: "",
    eligibility: "",
    notes: "",
  };
}
