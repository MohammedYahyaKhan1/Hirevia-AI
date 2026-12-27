import { ObjectId } from "mongodb";

const VALID_DIFFICULTIES = ["easy", "medium", "hard"];
const VALID_OUTCOMES = ["selected", "rejected", "pending", "withdrew"];

export function moderatorSet(env = process.env, explicit = null) {
  if (Array.isArray(explicit)) {
    return new Set(explicit.map((e) => String(e || "").trim().toLowerCase()).filter(Boolean));
  }
  return new Set(
    String(env.MODERATOR_EMAILS || "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

function slugify(name) {
  return String(name || "")
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function safeUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const url = new URL(raw.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "";
    return url.href;
  } catch {
    return "";
  }
}

export const SAMPLE_COMPANIES = [
  {
    name: "Nimbus Cloud",
    website: "https://careers.nimbus.example",
    roles: ["Frontend Developer Intern", "Full-Stack Developer"],
    salaryRanges: [{ role: "Frontend Developer Intern", min: 450000, max: 650000, currency: "INR", sourceDate: "2026-10-01" }],
    recruitmentRounds: ["Online assessment", "Technical interview", "Hiring manager round"],
    eligibility: "Final-year B.Tech / BCA students, CGPA 7.0+",
    prepResources: [{ title: "Nimbus Frontend Guide (Sample)", url: "https://docs.nimbus.example/prep" }],
    interviewQuestions: ["How do you ensure keyboard accessibility in modals?", "Explain React state reconciliation."],
  },
  {
    name: "Kestrel Data",
    website: "https://careers.kestrel.example",
    roles: ["Backend Engineer (Node.js)", "Data Platform Intern"],
    salaryRanges: [{ role: "Backend Engineer (Node.js)", min: 600000, max: 900000, currency: "INR", sourceDate: "2026-10-15" }],
    recruitmentRounds: ["Coding screen", "System design basics", "Team fit discussion"],
    eligibility: "2026–2027 graduates, CS/IT or equivalent",
    prepResources: [{ title: "MongoDB Indexing Basics (Sample)", url: "https://docs.kestrel.example/indexes" }],
    interviewQuestions: ["How do compound indexes affect sort order?", "Walk through handling duplicate webhook events."],
  },
  {
    name: "Banyan FinTech",
    website: "https://careers.banyan.example",
    roles: ["Java Backend Trainee"],
    salaryRanges: [{ role: "Java Backend Trainee", min: 550000, max: 800000, currency: "INR", sourceDate: "2026-09-20" }],
    recruitmentRounds: ["Aptitude & Java test", "Core Java technical interview", "HR round"],
    eligibility: "No active backlogs, strong OOP fundamentals",
    prepResources: [{ title: "Java Concurrency Notes (Sample)", url: "https://docs.banyan.example/java" }],
    interviewQuestions: ["Explain immutability and thread safety in Java.", "How do SQL transactions prevent double spending?"],
  },
];

export async function seedSampleCompanies(db) {
  const now = new Date();
  for (const item of SAMPLE_COMPANIES) {
    const slug = slugify(item.name);
    await db.companies.updateOne(
      { slug },
      { $setOnInsert: { _id: new ObjectId(), slug, ...item, dataSource: "official", createdAt: now, updatedAt: now } },
      { upsert: true },
    );
  }
}

function publicExperience(doc, viewerId, { includeModeration = false } = {}) {
  // Strictly omit authorId, author email, author name, and reporter IDs from public responses.
  const base = {
    id: String(doc._id),
    companyId: String(doc.companyId),
    role: doc.role,
    difficulty: doc.difficulty,
    outcome: doc.outcome,
    rating: doc.rating,
    roundsSummary: doc.roundsSummary,
    questions: doc.questions || [],
    tips: doc.tips || "",
    status: doc.status,
    reportCount: doc.reportCount || 0,
    isAuthor: viewerId ? String(doc.authorId) === String(viewerId) : false,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
  if (includeModeration) {
    base.moderationNote = doc.moderationNote || "";
    base.reportReasons = (doc.reports || []).map((r) => ({ reason: r.reason, createdAt: r.createdAt }));
  }
  return base;
}

function computeStats(approvedDocs) {
  const count = approvedDocs.length;
  const avgRating = count
    ? Math.round((approvedDocs.reduce((sum, d) => sum + d.rating, 0) / count) * 10) / 10
    : null;
  const difficulty = { easy: 0, medium: 0, hard: 0 };
  const outcome = { selected: 0, rejected: 0, pending: 0, withdrew: 0 };
  for (const d of approvedDocs) {
    if (d.difficulty in difficulty) difficulty[d.difficulty]++;
    if (d.outcome in outcome) outcome[d.outcome]++;
  }
  return { count, averageRating: avgRating, difficulty, outcome };
}

function validateExperience(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Provide interview experience details." };
  }
  const role = typeof body.role === "string" ? body.role.trim() : "";
  const difficulty = body.difficulty;
  const outcome = body.outcome;
  const rating = Number(body.rating);
  const roundsSummary = typeof body.roundsSummary === "string" ? body.roundsSummary.trim() : "";
  const tips = typeof body.tips === "string" ? body.tips.trim() : "";
  const rawQuestions = Array.isArray(body.questions)
    ? body.questions
    : typeof body.questions === "string"
      ? body.questions.split("\n")
      : [];
  const questions = rawQuestions
    .map((q) => String(q || "").trim())
    .filter(Boolean)
    .slice(0, 20)
    .map((q) => q.slice(0, 300));

  if (!role || role.length > 100) return { error: "Enter a role title (1–100 characters)." };
  if (!VALID_DIFFICULTIES.includes(difficulty)) return { error: "Choose easy, medium, or hard difficulty." };
  if (!VALID_OUTCOMES.includes(outcome)) return { error: "Choose selected, rejected, pending, or withdrew outcome." };
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { error: "Rating must be a whole number from 1 to 5." };
  if (!roundsSummary || roundsSummary.length > 1500) return { error: "Provide a rounds summary (1–1,500 characters)." };
  if (tips.length > 1000) return { error: "Tips must be 1,000 characters or fewer." };
  return { value: { role, difficulty, outcome, rating, roundsSummary, questions, tips } };
}

function validateCompany(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Provide company profile details." };
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 80) return { error: "Enter a company name (1–80 characters)." };
  const website = body.website ? safeUrl(body.website) : "";
  if (body.website && !website) return { error: "Use a valid HTTP or HTTPS website URL." };
  const cleanList = (arr, max, len) =>
    Array.isArray(arr) ? arr.map((s) => String(s || "").trim()).filter(Boolean).slice(0, max).map((s) => s.slice(0, len)) : [];
  const salaryRanges = Array.isArray(body.salaryRanges)
    ? body.salaryRanges
        .filter((r) => r && Number.isFinite(Number(r.min)) && Number.isFinite(Number(r.max)) && Number(r.min) <= Number(r.max))
        .slice(0, 15)
        .map((r) => ({
          role: String(r.role || "").trim().slice(0, 100),
          min: Math.round(Number(r.min)),
          max: Math.round(Number(r.max)),
          currency: "INR",
          sourceDate: /^\d{4}-\d{2}-\d{2}$/.test(String(r.sourceDate || "")) ? String(r.sourceDate) : "",
        }))
    : [];
  const prepResources = Array.isArray(body.prepResources)
    ? body.prepResources
        .map((p) => ({ title: String(p?.title || "").trim().slice(0, 120), url: safeUrl(p?.url || "") }))
        .filter((p) => p.title && p.url)
        .slice(0, 20)
    : [];
  return {
    value: {
      slug: slugify(name),
      name,
      website,
      roles: cleanList(body.roles, 30, 100),
      salaryRanges,
      recruitmentRounds: cleanList(body.recruitmentRounds, 20, 120),
      eligibility: typeof body.eligibility === "string" ? body.eligibility.trim().slice(0, 400) : "",
      prepResources,
      interviewQuestions: cleanList(body.interviewQuestions, 30, 300),
      dataSource: "official",
    },
  };
}

export function installCompanies(app, db, { env = process.env, moderators = null } = {}) {
  const { companies, interviewExperiences, memberships } = db;
  const allowlist = moderatorSet(env, moderators);
  async function isModerator(user) {
    if (!user?.emailVerified) return false;
    if (allowlist.has(String(user.email || "").toLowerCase())) return true;
    const adminMem = await memberships?.findOne({ userId: user._id, role: "admin", status: "active" }, { projection: { _id: 1 } });
    return Boolean(adminMem);
  }
  const base = "/api/companies";

  app.get(base, async (req, res) => {
    if ((await companies.countDocuments()) === 0) {
      await seedSampleCompanies(db);
    }
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const filter = q
      ? { name: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").slice(0, 80), "i") }
      : {};
    const list = await companies.find(filter).sort({ name: 1 }).limit(100).toArray();
    const ids = list.map((c) => c._id);
    const approved = ids.length
      ? await interviewExperiences.find({ companyId: { $in: ids }, status: "approved" }).toArray()
      : [];
    const byCompany = new Map();
    for (const exp of approved) {
      const k = String(exp.companyId);
      if (!byCompany.has(k)) byCompany.set(k, []);
      byCompany.get(k).push(exp);
    }

    res.json({
      isModerator: await isModerator(req.user),
      items: list.map((c) => ({
        id: String(c._id),
        slug: c.slug,
        name: c.name,
        website: c.website || "",
        roles: c.roles || [],
        eligibility: c.eligibility || "",
        dataSource: "official",
        stats: computeStats(byCompany.get(String(c._id)) || []),
      })),
    });
  });

  app.get(base + "/moderation", async (req, res) => {
    if (!(await isModerator(req.user))) return res.status(403).json({ error: "Moderator access required." });
    const [pending, reported, allCompanies] = await Promise.all([
      interviewExperiences.find({ status: "pending" }).sort({ updatedAt: 1 }).limit(100).toArray(),
      interviewExperiences.find({ status: "approved", reportCount: { $gt: 0 } }).sort({ reportCount: -1, updatedAt: -1 }).limit(100).toArray(),
      companies.find({}, { projection: { name: 1, slug: 1 } }).toArray(),
    ]);
    const names = new Map(allCompanies.map((c) => [String(c._id), { name: c.name, slug: c.slug }]));
    const attach = (doc) => ({
      ...publicExperience(doc, req.ownerId, { includeModeration: true }),
      companyName: names.get(String(doc.companyId))?.name || "Unknown",
      companySlug: names.get(String(doc.companyId))?.slug || "",
    });
    res.json({
      pending: pending.map(attach),
      reported: reported.map(attach),
    });
  });

  app.get(base + "/my-experiences", async (req, res) => {
    const [mine, allCompanies] = await Promise.all([
      interviewExperiences.find({ authorId: req.ownerId }).sort({ updatedAt: -1 }).limit(50).toArray(),
      companies.find({}, { projection: { name: 1, slug: 1 } }).toArray(),
    ]);
    const names = new Map(allCompanies.map((c) => [String(c._id), { name: c.name, slug: c.slug }]));
    res.json({
      items: mine.map((doc) => ({
        ...publicExperience(doc, req.ownerId, { includeModeration: false }),
        moderationNote: doc.moderationNote || "",
        companyName: names.get(String(doc.companyId))?.name || "Unknown",
        companySlug: names.get(String(doc.companyId))?.slug || "",
      })),
    });
  });

  app.post(base, async (req, res) => {
    if (!(await isModerator(req.user))) return res.status(403).json({ error: "Moderator access required." });
    const { value, error } = validateCompany(req.body);
    if (error) return res.status(400).json({ error });
    const now = new Date();
    const doc = await companies.findOneAndUpdate(
      { slug: value.slug },
      { $set: { ...value, updatedAt: now }, $setOnInsert: { _id: new ObjectId(), createdAt: now } },
      { upsert: true, returnDocument: "after" },
    );
    res.status(201).json({ id: String(doc._id), ...value });
  });

  app.get(base + "/:slug", async (req, res) => {
    const company = await companies.findOne({ slug: String(req.params.slug || "").toLowerCase() });
    if (!company) return res.status(404).json({ error: "Company profile not found." });

    const [approved, mine] = await Promise.all([
      interviewExperiences.find({ companyId: company._id, status: "approved" }).sort({ createdAt: -1 }).toArray(),
      interviewExperiences.find({ companyId: company._id, authorId: req.ownerId }).sort({ updatedAt: -1 }).toArray(),
    ]);

    res.json({
      isModerator: await isModerator(req.user),
      company: {
        id: String(company._id),
        slug: company.slug,
        name: company.name,
        website: company.website || "",
        roles: company.roles || [],
        salaryRanges: company.salaryRanges || [],
        recruitmentRounds: company.recruitmentRounds || [],
        eligibility: company.eligibility || "",
        prepResources: company.prepResources || [],
        interviewQuestions: company.interviewQuestions || [],
        dataSource: "official",
        updatedAt: company.updatedAt,
      },
      stats: computeStats(approved),
      experiences: approved.map((d) => publicExperience(d, req.ownerId)),
      myExperiences: mine.map((d) => ({
        ...publicExperience(d, req.ownerId),
        moderationNote: d.moderationNote || "",
      })),
    });
  });

  app.post(base + "/:slug/experiences", async (req, res) => {
    const company = await companies.findOne({ slug: String(req.params.slug || "").toLowerCase() });
    if (!company) return res.status(404).json({ error: "Company profile not found." });
    const { value, error } = validateExperience(req.body);
    if (error) return res.status(400).json({ error });

    const now = new Date();
    const record = {
      _id: new ObjectId(),
      companyId: company._id,
      authorId: req.ownerId,
      ...value,
      status: "pending", // Private until approved by a moderator
      moderationNote: "",
      reports: [],
      reportCount: 0,
      createdAt: now,
      updatedAt: now,
      moderatedAt: null,
    };
    await interviewExperiences.insertOne(record);
    res.status(201).json(publicExperience(record, req.ownerId));
  });

  app.put(base + "/experiences/:expId", async (req, res) => {
    const id = req.params.expId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid experience ID." });
    const { value, error } = validateExperience(req.body);
    if (error) return res.status(400).json({ error });

    // Editing resets status to "pending" so unreviewed changes never appear publicly without re-moderation.
    const updated = await interviewExperiences.findOneAndUpdate(
      { _id: new ObjectId(id), authorId: req.ownerId },
      {
        $set: {
          ...value,
          status: "pending",
          moderationNote: "",
          updatedAt: new Date(),
        },
      },
      { returnDocument: "after" },
    );
    if (!updated) return res.status(404).json({ error: "Experience not found." });
    res.json(publicExperience(updated, req.ownerId));
  });

  app.delete(base + "/experiences/:expId", async (req, res) => {
    const id = req.params.expId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid experience ID." });
    const filter = (await isModerator(req.user))
      ? { _id: new ObjectId(id) }
      : { _id: new ObjectId(id), authorId: req.ownerId };
    const result = await interviewExperiences.deleteOne(filter);
    if (!result.deletedCount) return res.status(404).json({ error: "Experience not found." });
    res.sendStatus(204);
  });

  app.post(base + "/experiences/:expId/report", async (req, res) => {
    const id = req.params.expId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid experience ID." });
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (!reason || reason.length > 300) return res.status(400).json({ error: "Enter a brief report reason (1–300 characters)." });

    const objId = new ObjectId(id);
    const existing = await interviewExperiences.findOne({ _id: objId, status: "approved" });
    if (!existing) return res.status(404).json({ error: "Approved experience not found." });

    // Prevent the same user from inflating reportCount twice
    const alreadyReported = (existing.reports || []).some((r) => String(r.reporterId) === String(req.ownerId));
    if (alreadyReported) {
      return res.json({ reported: true, duplicate: true, reportCount: existing.reportCount || 0 });
    }
    const updated = await interviewExperiences.findOneAndUpdate(
      { _id: objId, status: "approved" },
      {
        $push: { reports: { reporterId: req.ownerId, reason, createdAt: new Date() } },
        $inc: { reportCount: 1 },
        $set: { updatedAt: new Date() },
      },
      { returnDocument: "after" },
    );
    res.status(201).json({ reported: true, duplicate: false, reportCount: updated.reportCount });
  });

  app.post(base + "/moderation/:expId", async (req, res) => {
    if (!(await isModerator(req.user))) return res.status(403).json({ error: "Moderator access required." });
    const id = req.params.expId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid experience ID." });
    const { decision, note = "" } = req.body || {};
    if (!["approve", "reject", "clear_reports"].includes(decision)) {
      return res.status(400).json({ error: "Choose approve, reject, or clear_reports." });
    }
    if (typeof note !== "string" || note.length > 300) {
      return res.status(400).json({ error: "Moderation note must be 300 characters or fewer." });
    }
    const now = new Date();
    const update =
      decision === "clear_reports"
        ? { $set: { reports: [], reportCount: 0, moderationNote: note.trim(), moderatedAt: now, updatedAt: now } }
        : {
            $set: {
              status: decision === "approve" ? "approved" : "rejected",
              moderationNote: note.trim(),
              moderatedAt: now,
              updatedAt: now,
            },
          };
    const updated = await interviewExperiences.findOneAndUpdate(
      { _id: new ObjectId(id) },
      update,
      { returnDocument: "after" },
    );
    if (!updated) return res.status(404).json({ error: "Experience not found." });
    res.json(publicExperience(updated, req.ownerId, { includeModeration: true }));
  });
}
