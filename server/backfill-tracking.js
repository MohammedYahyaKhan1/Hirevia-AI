import { MongoClient } from "mongodb";
import { collections } from "./auth.js";
import { campusRound, demoApplication } from "./tracking.js";

// Run with the application stopped. Read-only unless explicitly invoked with --apply.
const apply = process.argv.includes("--apply");
const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane",
  {serverSelectionTimeoutMS:5000});
const db = collections(client.db());
const app = {locals:{}};
const totals = {mode:apply ? "apply" : "preview", demoLinks:0, campusRounds:0, skipped:0};
try {
  if (apply) for (const col of [db.applications,db.interviews,db.offers])
    await col.createIndex({ownerId:1,sourceKey:1},{unique:true,partialFilterExpression:{sourceKey:{$type:"string"}}});
  for await (const n of db.notifications.find({demo:true,applicationId:null,"sample.status":"Applied","sample.applied":{$type:"date"}})) {
    if (!n.sample.company || !n.sample.role || !await db.users.findOne({_id:n.ownerId})) { totals.skipped++; continue; }
    totals.demoLinks++;
    if (apply) {
      const record = await demoApplication(app,db,n,n.demoZone || "UTC");
      await db.notifications.updateOne({_id:n._id,ownerId:n.ownerId,applicationId:null},{$set:{applicationId:String(record._id)}});
    }
  }
  for await (const slot of db.driveSchedules.find({})) {
    const ownerId = slot.studentId;
    const r = await db.driveApplications.findOne({_id:slot.driveApplicationId,studentId:ownerId,
      driveId:slot.driveId,institutionId:slot.institutionId,status:"submitted"});
    if (!r?.trackerApplicationId || !await db.applications.findOne({_id:r.trackerApplicationId,ownerId,campusDriveId:slot.driveId})) {
      totals.skipped++;
      continue;
    }
    const existing = await db.interviews.findOne({ownerId,campusScheduleId:slot._id});
    if (existing && +existing.updatedAt >= +slot.updatedAt) continue;
    if (!existing && await db.interviews.findOne({ownerId,applicationId:r.trackerApplicationId,start:slot.start,round:slot.round})) {
      totals.skipped++;
      continue;
    }
    totals.campusRounds++;
    if (apply) await campusRound(app,db,r,slot);
  }
  console.log(totals);
} finally { await client.close(); }
