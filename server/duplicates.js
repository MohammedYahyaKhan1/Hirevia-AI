import { createHash } from "node:crypto";

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const normalize = text => (text || "").normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

export function canonicalJobUrl(raw) {
  if (!raw) return "";
  try {
    const url = new URL(raw);
    for (const name of [...url.searchParams.keys()]) {
      if (/^(utm_.*|gclid|dclid|fbclid|msclkid|mc_cid|mc_eid|trk|trackingId|li_fat_id)$/i.test(name))
        url.searchParams.delete(name);
    }
    url.searchParams.sort();
    url.pathname = url.pathname.replace(/\/+$/, "");
    // Preserve unknown parameters, path case and fragments used by routed job pages.
    return url.href;
  } catch {
    return "";
  }
}

export function identity(item) {
  return {
    pair: digest([normalize(item.company), normalize(item.role)]),
    requisition: normalize(item.requisitionId),
    url: canonicalJobUrl(item.jobUrl),
  };
}

export function matches(a, b) {
  if (a.pair !== b.pair) return false;
  if (a.requisition && b.requisition) return a.requisition === b.requisition;
  if (a.url && b.url) return a.url === b.url;
  return true;
}

export function publicApplication({ duplicatePair, createRequest, editRequest, editTimes, ...item }) {
  return { ...item, version: item.version ?? 0, history: item.history ?? [] };
}

const projection = { company: 1, role: 1, requisitionId: 1, jobUrl: 1, stage: 1 };

export async function findDuplicate(collection, ownerId, value, current) {
  const target = identity(value);
  if (current) {
    const before = identity(current);
    if (before.pair === target.pair && before.requisition === target.requisition && before.url === target.url)
      return null;
  }
  const filter = {
    ownerId, duplicatePair: { $in: [target.pair, null] },
    ...(current && { _id: { $ne: current._id } }),
  };
  for await (const candidate of collection.find(filter, { projection })) {
    if (matches(target, identity(candidate))) {
      const { _id, company, role, stage, requisitionId } = candidate;
      return { _id, company, role, stage, requisitionId };
    }
  }
  return null;
}

export function writeChecks(collection) {
  function prepare(req, res, next) {
    const key = req.get("Idempotency-Key");
    if (key !== undefined) {
      if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(key))
        return res.status(400).json({ error: "Invalid idempotency key." });
      req.attempt = { key: digest(key), payload: digest([req.data, req.key ? req.body.version : null]) };
    }
    if (req.body.saveAnyway !== undefined && typeof req.body.saveAnyway !== "boolean")
      return res.status(400).json({ error: "Invalid duplicate confirmation." });
    next();
  }

  async function replay(req, res) {
    if (!req.attempt) return false;
    const field = req.key ? "editRequest" : "createRequest";
    const record = await collection.findOne({
      ownerId: req.ownerId, ...(req.key && { _id: req.key._id }), [field + ".key"]: req.attempt.key,
    });
    if (!record) return false;
    if (record[field].payload !== req.attempt.payload)
      res.status(409).json({ code: "KEY_REUSED", error: "This submission key was used for different details." });
    else res.status(req.key ? 200 : 201).json(publicApplication(record));
    return true;
  }

  async function check(req, res, next) {
    if (await replay(req, res)) return;
    if (req.body.saveAnyway !== true) {
      const duplicate = await findDuplicate(collection, req.ownerId, req.data, req.current);
      if (duplicate) {
        // A concurrent retry may have committed during the duplicate lookup.
        if (await replay(req, res)) return;
        return res.status(409).json({ code: "DUPLICATE", error: "Possible duplicate application.", duplicate });
      }
    }
    req.data.duplicatePair = identity(req.data).pair;
    next();
  }
  return { prepare, replay, check };
}
