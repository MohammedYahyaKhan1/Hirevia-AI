import { DateTime, IANAZone } from "luxon";
import { catalog, messages, newDemo, describeDrive, makeMessage } from "./demo-data.js";

export async function seedDemo(db) {
  return db.campusDemo.updateOne({ _id: "catalog" }, { $set: { catalog, messages } }, { upsert: true });
}

const steps = {
  Applied: ["Shortlisted","Your application cleared the profile review.","View Results"],
  Shortlisted: ["Assessment scheduled","Your online aptitude and coding test is confirmed.","View Assessment"],
  "Assessment scheduled": ["Interview scheduled","Your technical panel is confirmed. Bring your project notes.","View Interview Details"],
  "Interview scheduled": ["Selected","Congratulations! You passed the final panel.","View Results"],
  Selected: ["Offer received","Review your compensation and response deadline.","View Offer"],
};

function present(state) {
  if (!state) return { enabled: false, version: 0 };
  const { enabled, version, zone, student, drives, inbox, reserve } = state;
  return enabled ? { enabled, version, zone, student, inbox, hasNew: !!reserve,
    drives: drives.map(d => ({ ...describeDrive(d, student), next: steps[d.status]?.[0] })) } : { enabled, version };
}

export function installDemo(app, db, sockets) {
  const path = "/api/campus/demo";
  const store = db.campusDemo;
  app.use(path, (req,res,next) => {
    res.set("Cache-Control","private, no-store");
    if (req.user.role !== "student") return res.status(403).json({error:"Student account required."});
    next();
  });
  app.get(path, async (req,res) => res.json(present(await store.findOne({ _id:req.ownerId }))));
  app.post(path, async (req,res) => {
    const { action, id, zone, version } = req.body || {};
    const key = { _id:req.ownerId };
    const previous = await store.findOne(key);
    const conflict = () => res.status(409).json({error:"Demo changed. Check the latest status and try again."});
    if ((previous?.version ?? 0) !== version) return conflict();
    const invalid = error => res.status(400).json({error});
    let state = previous;
    if (action === "reset" || (action === "start" && !state)) {
      if (typeof zone !== "string" || !IANAZone.isValidZone(zone)) return invalid("Invalid time zone.");
      const template = await store.findOne({_id:"catalog"});
      if (!template) return invalid("Run npm run seed:demo before starting.");
      state = { ...key, ...newDemo(template,zone) };
    } else if (action === "start" && state) state.enabled = true;
    else if (!state?.enabled) return invalid("Start the demo first.");
    else if (action === "hide") state.enabled = false;
    else if (action === "publish" && state.reserve) {
      state.drives.unshift(state.reserve);
      state.inbox.unshift(makeMessage(state.reserve,"New placement drive","Platform engineering registrations are now open.","Apply Now"));
      state.reserve = null;
    } else if (action === "readAll") {
      for (const message of state.inbox) message.read = true;
    } else if (["read","unread","star","archive","delete"].includes(action)) {
      const m = state.inbox.find(m => m.id === id);
      if (!m) return invalid("Message unavailable.");
      if (action === "delete") state.inbox = state.inbox.filter(m => m.id !== id);
      else if (action === "star") m.starred = !m.starred;
      else if (action === "archive") m.archived = !m.archived;
      else m.read = action === "read";
    } else {
      const d = state.drives.find(d => d.id === id);
      if (!d) return invalid("Drive unavailable.");
      const now = DateTime.now().setZone(state.zone);
      const notify = (...args) => state.inbox.unshift(makeMessage(d,...args));
      if (action === "save") d.saved = !d.saved;
      else if (action === "apply") {
        if (d.status) return conflict();
        const info = describeDrive(d,state.student);
        if (!info.eligible) return invalid("Eligibility requirements not met.");
        if (!info.canApply) return invalid("Registration is not open.");
        d.status = "Applied";
        d.appliedDate = now.toISODate();
        notify("Registration confirmation","Your demo registration has been saved. Track the next stage in Campus Placements.","Track Application");
      } else if (action === "withdraw" && steps[d.status] && d.status !== "Selected") {
        d.status = "Withdrawn";
        notify("Application withdrawn","Your registration is closed. No further action is needed.","Track Application");
      } else if (action === "advance" && steps[d.status]) {
        const [status,body,link] = steps[d.status];
        d.status = status;
        if (status.endsWith("scheduled")) d.start = now.plus({days:1}).set({hour:10,minute:0,second:0,millisecond:0}).toJSDate();
        if (status === "Offer received") {
          d.offerDate = now.toISODate();
          d.offerDeadline = now.plus({days:3}).toISODate();
        }
        notify(status,body,link,true);
      } else return invalid("Action unavailable.");
    }
    state.version = version + 1;
    // One compare-and-swap covers both the application and its confirmation.
    try {
      const saved = await store.replaceOne({ ...key, version }, state, { upsert: !previous });
      if (!saved.matchedCount && !saved.upsertedCount) return conflict();
    } catch (e) { if (e.code === 11000) return conflict(); throw e; }
    sockets()?.io.to("user:" + req.ownerId).emit("campus:demo",{version:state.version});
    res.json(present(state));
  });
}
