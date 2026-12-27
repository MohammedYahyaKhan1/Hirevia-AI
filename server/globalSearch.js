const ALLOWED_TYPES = ["all", "applications", "companies", "jobs", "interviews", "drives", "documents"];

export function escapeRegex(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function rankText(qLower, ...fields) {
  let best = 0;
  for (const raw of fields) {
    if (typeof raw !== "string") continue;
    const s = raw.toLowerCase();
    if (!s) continue;
    if (s === qLower) best = Math.max(best, 3);
    else if (s.startsWith(qLower)) best = Math.max(best, 2);
    else if (s.includes(qLower)) best = Math.max(best, 1);
  }
  return best;
}

function sortAndPage(items, qLower, page, limit) {
  items.sort((a, b) => {
    const diff = rankText(qLower, b.title, b.subtitle) - rankText(qLower, a.title, a.subtitle);
    if (diff !== 0) return diff;
    return String(a.id).localeCompare(String(b.id));
  });
  const total = items.length;
  const start = (page - 1) * limit;
  const paged = items.slice(start, start + limit);
  return {
    total,
    hasMore: start + limit < total,
    page,
    limit,
    items: paged,
  };
}

export function installGlobalSearch(app, db, { authenticate }) {
  function requireVerified(req, res, next) {
    if (req.user?.emailVerified !== true) {
      return res.status(403).json({ error: "Verify your email to continue." });
    }
    next();
  }

  app.get("/api/search", authenticate, requireVerified, async (req, res) => {
    const rawQ = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (rawQ.length > 120) {
      return res.status(400).json({ error: "Search query must be 120 characters or fewer." });
    }
    const type = typeof req.query.type === "string" && req.query.type ? req.query.type : "all";
    if (!ALLOWED_TYPES.includes(type)) {
      return res.status(400).json({ error: "Invalid search category." });
    }
    const page = Number.parseInt(String(req.query.page ?? "1"), 10);
    const rawLimit = Number.parseInt(String(req.query.limit ?? (type === "all" ? "5" : "10")), 10);
    if (!Number.isInteger(page) || page < 1 || page > 1000) {
      return res.status(400).json({ error: "Page must be between 1 and 1000." });
    }
    const limit = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), 25) : 5;

    if (!rawQ) {
      return res.json({ query: "", type, page, limit, total: 0, groups: {} });
    }

    const qLower = rawQ.toLowerCase();
    const rx = new RegExp(escapeRegex(rawQ), "i");
    const want = (name) => type === "all" || type === name;
    const isStudent = req.user.role === "student";
    const groups = {};
    const now = new Date();
    const CAP = 250; // Bound per-collection metadata scan before deterministic ranking & pagination.

    // 1. Applications (owner-scoped, student only; never exposes notes)
    if (want("applications") && db.applications && isStudent) {
      const docs = await db.applications
        .find(
          {
            ownerId: req.ownerId,
            $or: [{ company: rx }, { role: rx }, { requisitionId: rx }],
          },
          { projection: { company: 1, role: 1, stage: 1, followUp: 1 } },
        )
        .limit(CAP)
        .toArray();
      groups.applications = sortAndPage(
        docs.map((d) => ({
          id: String(d._id),
          type: "applications",
          title: d.company,
          subtitle: `${d.role} · ${d.stage}`,
          view: "applications",
        })),
        qLower,
        page,
        limit,
      );
    }

    // 2. Companies (official profiles)
    if (want("companies") && db.companies) {
      const docs = await db.companies
        .find(
          { $or: [{ name: rx }, { roles: rx }] },
          { projection: { slug: 1, name: 1, roles: 1 } },
        )
        .limit(CAP)
        .toArray();
      groups.companies = sortAndPage(
        docs.map((d) => ({
          id: String(d._id),
          slug: d.slug,
          type: "companies",
          title: d.name,
          subtitle: (d.roles || []).slice(0, 3).join(", ") || "Company profile",
          view: "companies",
        })),
        qLower,
        page,
        limit,
      );
    }

    // 3. Job listings (non-expired catalogue)
    if (want("jobs") && db.jobListings) {
      const docs = await db.jobListings
        .find(
          {
            $and: [
              { $or: [{ expiresAt: { $gt: now } }, { expiresAt: null }] },
              { $or: [{ company: rx }, { role: rx }, { skills: rx }, { location: rx }] },
            ],
          },
          { projection: { company: 1, role: 1, location: 1, workMode: 1 } },
        )
        .limit(CAP)
        .toArray();
      groups.jobs = sortAndPage(
        docs.map((d) => ({
          id: String(d._id),
          type: "jobs",
          title: `${d.company} — ${d.role}`,
          subtitle: [d.location, d.workMode].filter(Boolean).join(" · ") || "Job listing",
          view: "jobs",
        })),
        qLower,
        page,
        limit,
      );
    }

    // 4. Interviews (owner-scoped, non-cancelled; never exposes meetingLink or private notes)
    if (want("interviews") && db.interviews && isStudent) {
      const docs = await db.interviews
        .find(
          {
            ownerId: req.ownerId,
            status: { $ne: "Cancelled" },
            $or: [{ round: rx }, { outcome: rx }],
          },
          { projection: { round: 1, start: 1, status: 1 } },
        )
        .limit(CAP)
        .toArray();
      groups.interviews = sortAndPage(
        docs.map((d) => ({
          id: String(d._id),
          type: "interviews",
          title: d.round,
          subtitle: `${d.status}${d.start ? " · " + new Date(d.start).toLocaleDateString("en-IN") : ""}`,
          view: "interviews",
        })),
        qLower,
        page,
        limit,
      );
    }

    // 5. Campus drives (strictly live membership check; revoked/other-college drives excluded!)
    if (want("drives") && db.campusDrives && db.memberships) {
      const activeMems = await db.memberships
        .find({ userId: req.ownerId, status: "active" }, { projection: { institutionId: 1, role: 1 } })
        .toArray();
      const officerInstIds = activeMems.filter((m) => m.role === "officer" && m.institutionId).map((m) => m.institutionId);
      const studentInstIds = activeMems.filter((m) => m.role === "student" && m.institutionId).map((m) => m.institutionId);
      const scopeClauses = [];
      if (officerInstIds.length) scopeClauses.push({ institutionId: { $in: officerInstIds } });
      if (studentInstIds.length) scopeClauses.push({ institutionId: { $in: studentInstIds }, status: "open" });

      if (scopeClauses.length) {
        const docs = await db.campusDrives
          .find(
            {
              $and: [
                { $or: scopeClauses },
                { $or: [{ companyName: rx }, { role: rx }, { eligibility: rx }, { rounds: rx }] },
              ],
            },
            { projection: { companyName: 1, role: 1, status: 1, institutionName: 1 } },
          )
          .limit(CAP)
          .toArray();
        const isOfficerMatch = new Set(officerInstIds.map(String));
        groups.drives = sortAndPage(
          docs.map((d) => ({
            id: String(d._id),
            type: "drives",
            title: `${d.companyName} — ${d.role}`,
            subtitle: `${d.institutionName || "Campus"} · ${d.status}`,
            view: isOfficerMatch.has(String(d.institutionId)) ? "officer" : "campus",
          })),
          qLower,
          page,
          limit,
        );
      } else {
        groups.drives = { total: 0, hasMore: false, page, limit, items: [] };
      }
    }

    // 6. Documents (strictly owner-scoped metadata only; never leaks foreign filenames or storageKey)
    if (want("documents") && db.documents && isStudent) {
      const docs = await db.documents
        .find(
          {
            ownerId: req.ownerId,
            $or: [{ label: rx }, { originalName: rx }, { type: rx }],
          },
          { projection: { label: 1, originalName: 1, type: 1, version: 1 } },
        )
        .limit(CAP)
        .toArray();
      groups.documents = sortAndPage(
        docs.map((d) => ({
          id: String(d._id),
          type: "documents",
          title: d.label || d.originalName,
          subtitle: `${d.type} v${d.version ?? 1} · ${d.originalName}`,
          view: "documents",
        })),
        qLower,
        page,
        limit,
      );
    }

    const total = Object.values(groups).reduce((sum, g) => sum + (g?.total || 0), 0);
    res.json({ query: rawQ, type, page, limit, total, groups });
  });
}
