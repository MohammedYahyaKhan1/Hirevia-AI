import { MongoClient, ObjectId } from "mongodb";
import { performance } from "node:perf_hooks";
import { collections, ensureIndexes } from "./auth.js";
import { memoryCache, safeCacheGet, safeCacheSet } from "./cache.js";

function seededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

export async function runBenchmark(uri = process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test", { appsPerOwner = 500, ownerCount = 4 } = {}) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  const prefix = "bench_" + Date.now() + "_" + Math.floor(Math.random() * 1e6) + "_";
  const db = collections(client.db(), prefix);

  try {
    await ensureIndexes(db);
    const rand = seededRandom(42);
    const stages = ["Applied", "Screening", "Interview", "Offer", "Closed"];
    const companies = ["Nimbus", "Kestrel", "Banyan", "Orbit", "Zephyr", "Quarry", "Pulse", "Strata"];
    const owners = Array.from({ length: ownerCount }, () => new ObjectId());
    const now = Date.now();
    const docs = [];

    for (const ownerId of owners) {
      for (let i = 0; i < appsPerOwner; i++) {
        const dayOffset = Math.floor(rand() * 365);
        const d = new Date(now - dayOffset * 86400000);
        const iso = d.toISOString().slice(0, 10);
        docs.push({
          _id: new ObjectId(),
          ownerId,
          company: companies[Math.floor(rand() * companies.length)] + " " + (i % 25),
          role: i % 2 === 0 ? "Software Engineer" : "Frontend Intern",
          stage: stages[Math.floor(rand() * stages.length)],
          appliedDate: iso,
          followUp: i % 3 === 0 ? iso : null,
          priority: ["Low", "Medium", "High"][Math.floor(rand() * 3)],
          source: "Campus",
          notes: "Synthetic benchmark note " + i,
          version: 1,
          createdAt: d,
          updatedAt: d,
        });
      }
    }
    await db.applications.insertMany(docs);
    const owner = owners[0];
    const today = new Date().toISOString().slice(0, 10);

    const summarizeExplain = (exp) => {
      const stats = exp.executionStats || {};
      const findIndex = (plan) => {
        if (!plan) return "UNKNOWN";
        if (plan.indexName) return `${plan.stage} (${plan.indexName})`;
        if (plan.inputStage) return findIndex(plan.inputStage);
        return plan.stage || "UNKNOWN";
      };
      return {
        plan: findIndex(exp.queryPlanner?.winningPlan),
        executionTimeMs: stats.executionTimeMillis ?? 0,
        keysExamined: stats.totalKeysExamined ?? 0,
        docsExamined: stats.totalDocsExamined ?? 0,
        returned: stats.nReturned ?? 0,
      };
    };

    const listExplain = summarizeExplain(
      await db.applications
        .find({ ownerId: owner }, { projection: { history: 0, notes: 0 } })
        .sort({ updatedAt: -1, _id: -1 })
        .limit(10)
        .explain("executionStats"),
    );

    const dueExplain = summarizeExplain(
      await db.applications
        .find({ ownerId: owner, stage: { $ne: "Closed" }, followUp: { $gt: "", $lte: today } })
        .explain("executionStats"),
    );

    const stageExplain = summarizeExplain(
      await db.applications
        .find({ ownerId: owner, stage: "Interview", followUp: { $gt: "", $lte: today } })
        .explain("executionStats"),
    );

    const appliedExplain = summarizeExplain(
      await db.applications
        .find({ ownerId: owner, appliedDate: { $gte: "2026-01-01" } })
        .sort({ appliedDate: -1, _id: -1 })
        .limit(50)
        .explain("executionStats"),
    );

    // Measure cold vs warm dashboard count read with memoryCache
    const cache = memoryCache({ defaultTtlMs: 30_000 });
    const key = `user:${String(owner)}:counts:${today}`;

    const t0 = performance.now();
    const coldCounts = {
      total: await db.applications.countDocuments({ ownerId: owner }),
      interviews: await db.applications.countDocuments({ ownerId: owner, stage: "Interview" }),
      offers: await db.applications.countDocuments({ ownerId: owner, stage: "Offer" }),
      dueNow: await db.applications.countDocuments({ ownerId: owner, stage: { $ne: "Closed" }, followUp: { $gt: "", $lte: today } }),
    };
    await safeCacheSet(cache, key, coldCounts, 30_000);
    const coldMs = Math.round((performance.now() - t0) * 100) / 100;

    const t1 = performance.now();
    const warmCounts = await safeCacheGet(cache, key);
    const warmMs = Math.round((performance.now() - t1) * 100) / 100;

    return {
      dataset: { owners: ownerCount, appsPerOwner, totalDocs: docs.length },
      explain: { list: listExplain, dueNow: dueExplain, stageFollowUp: stageExplain, appliedDateRange: appliedExplain },
      timings: { coldCountsMs: coldMs, warmCountsMs: warmMs, matches: JSON.stringify(coldCounts) === JSON.stringify(warmCounts) },
      cacheStats: cache.stats(),
    };
  } finally {
    const names = await client.db().listCollections().toArray();
    for (const c of names) {
      if (c.name.startsWith(prefix)) await client.db().collection(c.name).drop();
    }
    await client.close();
  }
}

if (import.meta.main) {
  runBenchmark()
    .then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}
