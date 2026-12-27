import { paginate } from "./pagination.js";
import { activity, createOnce, offerDecision } from "./tracking.js";
import { ObjectId } from "mongodb";
import { calendarDate } from "./search.js";
import { DEFAULT_OFFER_WEIGHTS, compareOffers, validateOfferWeights } from "./offerEngine.js";

const VALID_MODES = ["remote", "hybrid", "onsite", "any"];

function optionalInr(val, label) {
  if (val === null || val === undefined || val === "") return { value: null };
  const num = Number(val);
  if (!Number.isInteger(num) || num < 0 || num > 100000000) {
    return { error: `${label} must be a whole INR amount from 0 to 100,000,000.` };
  }
  return { value: num };
}

function optionalInt(val, min, max, label) {
  if (val === null || val === undefined || val === "") return { value: null };
  const num = Number(val);
  if (!Number.isInteger(num) || num < min || num > max) {
    return { error: `${label} must be a whole number from ${min} to ${max}.` };
  }
  return { value: num };
}

function validateOffer(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Provide offer details." };
  }
  const company = typeof body.company === "string" ? body.company.trim() : "";
  const role = typeof body.role === "string" ? body.role.trim() : "";
  if (!company || company.length > 80) return { error: "Enter a company name (1–80 characters)." };
  if (!role || role.length > 100) return { error: "Enter a role title (1–100 characters)." };

  const applicationId = body.applicationId;
  if (typeof applicationId !== "string" || !ObjectId.isValid(applicationId)) {
    return { error: "Select a valid linked application." };
  }

  const annualCtc = optionalInr(body.annualCtc, "Annual CTC");
  const fixedPay = optionalInr(body.fixedPay, "Fixed pay");
  const variablePay = optionalInr(body.variablePay, "Variable pay");
  const monthlyTakeHome = optionalInr(body.monthlyTakeHome, "Stated monthly take-home");
  const relocationCost = optionalInr(body.relocationCost, "Relocation cost");
  const workDaysPerWeek = optionalInt(body.workDaysPerWeek, 1, 7, "Work days per week");
  const bondMonths = optionalInt(body.bondMonths, 0, 60, "Bond months");

  for (const check of [annualCtc, fixedPay, variablePay, monthlyTakeHome, relocationCost, workDaysPerWeek, bondMonths]) {
    if (check.error) return { error: check.error };
  }

  const location = typeof body.location === "string" ? body.location.trim().slice(0, 100) : "";
  const workMode = VALID_MODES.includes(body.workMode) ? body.workMode : "any";
  const requiresRelocation = body.requiresRelocation === true;
  const benefits = typeof body.benefits === "string" ? body.benefits.trim().slice(0, 500) : "";
  const notes = typeof body.notes === "string" ? body.notes.trim().slice(0, 1000) : "";
  const offerDate = body.offerDate ?? "";
  const acceptanceStatus = body.acceptanceStatus ?? "";
  if (typeof offerDate !== "string" || (offerDate && !calendarDate(offerDate)))
    return { error: "Enter a valid offer date." };
  if (!["", "Pending", "Accepted", "Declined", "Expired"].includes(acceptanceStatus))
    return { error: "Invalid acceptance status." };
  const acceptanceDeadline = typeof body.acceptanceDeadline === "string" ? body.acceptanceDeadline.trim() : "";
  if (acceptanceDeadline && !calendarDate(acceptanceDeadline)) {
    return { error: "Acceptance deadline must be a valid YYYY-MM-DD date." };
  }

  return {
    value: {
      applicationId: new ObjectId(applicationId),
      company,
      role,
      annualCtc: annualCtc.value,
      fixedPay: fixedPay.value,
      variablePay: variablePay.value,
      monthlyTakeHome: monthlyTakeHome.value, // Strictly stated — never inferred from CTC
      workDaysPerWeek: workDaysPerWeek.value,
      location,
      requiresRelocation,
      relocationCost: requiresRelocation ? relocationCost.value : 0,
      workMode,
      bondMonths: bondMonths.value,
      benefits,
      offerDate, acceptanceStatus, acceptanceDeadline,
      notes,
    },
  };
}

function publicOffer(doc) {
  return {
    id: String(doc._id), version: doc.version ?? 0,
    applicationId: String(doc.applicationId),
    company: doc.company,
    role: doc.role,
    annualCtc: doc.annualCtc ?? null,
    fixedPay: doc.fixedPay ?? null,
    variablePay: doc.variablePay ?? null,
    monthlyTakeHome: doc.monthlyTakeHome ?? null,
    workDaysPerWeek: doc.workDaysPerWeek ?? null,
    location: doc.location || "",
    requiresRelocation: Boolean(doc.requiresRelocation),
    relocationCost: doc.relocationCost ?? null,
    workMode: doc.workMode || "any",
    bondMonths: doc.bondMonths ?? null,
    benefits: doc.benefits || "",
    offerDate: doc.offerDate || "", acceptanceStatus: doc.acceptanceStatus || "",
    acceptanceDeadline: doc.acceptanceDeadline || "",
    notes: doc.notes || "",
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function installOffers(app, db) {
  const { users, offers, applications } = db;
  const base = "/api/offers";

  app.get(base, async (req, res) => {
    const weights = req.user.offerWeights || DEFAULT_OFFER_WEIGHTS;
    const [{ rows:offerRows, pagination }, appChoices] = await Promise.all([
      paginate(offers, {ownerId:req.ownerId}, req.query, {sort:{updatedAt:-1},fields:["company","role","location"],filterField:"acceptanceStatus",size:25}),
      applications.find(
        { ownerId: req.ownerId },
        { projection: { company: 1, role: 1, stage: 1, offerDeadline: 1 } },
      ).sort({ company: 1, role: 1 }).toArray(),
    ]);
    if (typeof req.query.focus==="string" && ObjectId.isValid(req.query.focus) && !offerRows.some(o=>String(o._id)===req.query.focus)) {
      const focus=await offers.findOne({_id:new ObjectId(req.query.focus),ownerId:req.ownerId});
      if(focus) offerRows.unshift(focus);
    }
    // Normalize against all of this user's offers, even when only one page is visible.
    const visible = new Set(offerRows.map(o=>String(o._id)));
    const scores = pagination.total > offerRows.length || req.query.q || req.query.status
      ? await offers.find({ownerId:req.ownerId},{projection:{notes:0,benefits:0}}).toArray() : offerRows;
    res.json({
      weights,
      pagination,
      offers: offerRows.map(publicOffer),
      comparison: compareOffers(scores, weights).filter(o=>visible.has(o.offerId)),
      applications: appChoices.map((a) => ({
        id: String(a._id),
        company: a.company,
        role: a.role,
        stage: a.stage,
        offerDeadline: a.offerDeadline || "",
      })),
    });
  });

  app.put(base + "/weights", async (req, res) => {
    const { value, error } = validateOfferWeights(req.body);
    if (error) return res.status(400).json({ error });
    await users.updateOne(
      { _id: req.ownerId, role: "student", emailVerified: true },
      { $set: { offerWeights: value } },
    );
    const offerRows = await offers.find({ ownerId: req.ownerId }).toArray();
    res.json({ weights: value, comparison: compareOffers(offerRows, value) });
  });

  app.post(base + "/compare", async (req, res) => {
    const rawWeights = req.body?.weights ?? req.user.offerWeights ?? DEFAULT_OFFER_WEIGHTS;
    const { value: weights, error } = validateOfferWeights(rawWeights);
    if (error) return res.status(400).json({ error });
    const ids = req.body?.offerIds;
    const filter = { ownerId: req.ownerId };
    if (Array.isArray(ids) && ids.length) {
      if (ids.some((id) => typeof id !== "string" || !ObjectId.isValid(id))) {
        return res.status(400).json({ error: "Invalid offer ID." });
      }
      filter._id = { $in: ids.map((id) => new ObjectId(id)) };
    }
    const offerRows = await offers.find(filter).toArray();
    res.json({ weights, comparison: compareOffers(offerRows, weights) });
  });

  app.post(base, async (req, res) => {
    const { value, error } = validateOffer(req.body);
    if (error) return res.status(400).json({ error });
    const linked = await applications.findOne(
      { _id: value.applicationId, ownerId: req.ownerId },
      { projection: { _id: 1 } },
    );
    if (!linked) return res.status(404).json({ error: "Linked application not found." });

    const now = new Date();
    value.acceptanceStatus ||= "Pending";
    const record = await createOnce(offers, { ownerId: req.ownerId, ...value, version: 1, createdAt: now, updatedAt: now },
      ["offer", value.applicationId, req.get("Idempotency-Key") || value]);
    await activity(app, db, req.ownerId, record.applicationId, "offer:" + record._id + ":1",
      "Offer received - " + record.acceptanceStatus, "Offer", record.createdAt);
    await app.locals.notifications?.notify({ ownerId:req.ownerId, category:"applicationUpdates",
      offerId:record._id, decision:record.acceptanceStatus, applicationId:record.applicationId, title:"Offer received from "+record.company, body:record.role+" is ready for review.", important:true,
      link:"/#view=offers", skipEmail:true, dedupeKey:"offer:"+record._id }).catch(()=>{});
    res.status(201).json(publicOffer(record));
  });

  app.put(base + "/:offerId", async (req, res) => {
    const id = req.params.offerId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid offer ID." });
    const { value, error } = validateOffer(req.body);
    if (error) return res.status(400).json({ error });
    const linked = await applications.findOne(
      { _id: value.applicationId, ownerId: req.ownerId },
      { projection: { _id: 1 } },
    );
    if (!linked) return res.status(404).json({ error: "Linked application not found." });

    const current = await offers.findOne({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!current) return res.status(404).json({ error: "Offer not found." });
    if (!current.applicationId.equals(value.applicationId))
      return res.status(400).json({ error: "An offer belongs to its original application." });
    if (req.body.version !== undefined && req.body.version !== (current.version ?? 0))
      return res.status(409).json({ error: "Offer changed. Reload before editing." });
    value.acceptanceStatus ||= current.acceptanceStatus || "Pending";
    const updated = await offers.findOneAndUpdate(
      { _id: current._id, ownerId: req.ownerId, version: current.version ?? null },
      { $set: { ...value, updatedAt: new Date() }, $inc: { version: 1 } },
      { returnDocument: "after" },
    );
    if (!updated) return res.status(409).json({ error: "Offer changed. Reload before editing." });
    if (updated.acceptanceStatus !== current.acceptanceStatus) await offerDecision(app, db, updated);
    else await activity(app,db,req.ownerId,updated.applicationId,"offer:"+id+":edit:"+updated.version,"Offer updated");
    res.json(publicOffer(updated));
  });

  app.delete(base + "/:offerId", async (req, res) => {
    const id = req.params.offerId;
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid offer ID." });
    const result = await offers.findOneAndDelete({ _id: new ObjectId(id), ownerId: req.ownerId });
    if (!result) return res.status(404).json({ error: "Offer not found." });
    await activity(app,db,req.ownerId,result.applicationId,"offer:"+id+":removed","Offer removed");
    await db.notifications.updateMany({ownerId:req.ownerId,offerId:id},{$set:{decision:"Removed",archived:true,readAt:new Date()}});
    res.sendStatus(204);
  });
}
