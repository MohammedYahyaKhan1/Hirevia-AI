import { DateTime } from "luxon";
import { openStatuses, completedStatuses, interviewSummary } from "../interviewRounds.js";
import { dashboardLists } from "../src/dashboard.js";
import { dashboardContext } from "./tracking.js";

const fields = { stage:1, interviewStatus:1, followUp:1, deadline:1, assessmentDate:1, offerDeadline:1, hasTrackedOffer:1, campusDriveId:1 };
const card = {company:1,role:1,stage:1,version:1,appliedDate:1,followUp:1,campusDriveId:1,isDemo:1};
const offerFields = {applicationId:1,acceptanceDeadline:1,acceptanceStatus:1};
const count = condition => ({$sum:{$cond:[condition,1,0]}});

export function summaryRoute(db) {
  return async (req,res) => {
    const {ownerId} = req;
    const {section="0", page="1"} = req.query;
    if (typeof section!=="string" || !/^[0-3]$/.test(section) || typeof page!=="string" || !/^[1-9]\d{0,5}$/.test(page))
      return res.status(400).json({error:"Invalid dashboard section or page."});
    let timeZone = req.user.profile?.timeZone || req.query.timeZone || "UTC";
    try { timeZone = new Intl.DateTimeFormat("en",{timeZone}).resolvedOptions().timeZone; }
    catch { timeZone="UTC"; }
    const now = new Date();
    const day = DateTime.fromJSDate(now,{zone:timeZone}).startOf("day");
    const live = {$and:[{$in:["$status",openStatuses]},{$eq:[{$type:"$start"},"date"]},
      {$gt:[{$ifNull:["$end","$start"]},now]}]};
    const detail = section !== "0";
    const [items,rounds,offers,recent] = await Promise.all([
      db.applications.find({ownerId},{projection:detail?{...fields,company:1,role:1}:fields}).toArray(),
      detail ? db.interviews.find({ownerId},{projection:{applicationId:1,status:1,start:1,end:1,round:1,mode:1}}).toArray() :
        db.interviews.aggregate([{$match:{ownerId}},{$group:{_id:"$applicationId",
          upcoming:count(live), completed:count({$in:["$status",completedStatuses]}),
          today:count({$and:[live,{$gte:["$start",day.toJSDate()]},{$lt:["$start",day.plus({days:1}).toJSDate()]}]}),
          nextEnd:{$min:{$cond:[live,{$ifNull:["$end","$start"]},null]}},
        }}]).toArray(),
      db.offers.find({ownerId},{projection:detail?{...offerFields,company:1,role:1,annualCtc:1,offerDate:1}:offerFields}).toArray(),
      db.applications.find({ownerId},{projection:card}).sort({updatedAt:-1,_id:-1}).limit(10).toArray(),
    ]);
    const linked = new Map(rounds.map(r=>[String(r._id),r]));
    const scheduled = detail ? undefined : new Set(recent.filter(a=>linked.get(String(a._id))?.upcoming).map(a=>String(a._id)));
    const deadlines = await dashboardContext(db,ownerId,recent,rounds,offers,scheduled);
    const base = {items:recent,total:items.length,limit:10,page:1,timeZone};
    if (detail) {
      const summary = interviewSummary(items,rounds,now,timeZone);
      const lists = dashboardLists({items,interviews:rounds,offers,deadlines,timeZone},now,summary);
      const rows = section==="1" ? [...lists[1],...summary.pending] : lists[Number(section)];
      const skip = (+page-1)*25;
      return res.json({...base,counts:lists.map(list=>list.length),interviewCounts:summary.counts,
        detail:{section:+section,rows:rows.slice(skip,skip+25),page:+page,total:rows.length,limit:25}});
    }
    const letters = new Map();
    for(const offer of offers) {
      const id = String(offer.applicationId);
      if(!letters.has(id)) letters.set(id,[]);
      letters.get(id).push(offer);
    }
    let due=deadlines.length, received=0, upcoming=0, completed=0, today=0;
    let refreshAt = +day.plus({days:1});
    for(const a of items) {
      const id=String(a._id), r=linked.get(id), entries=letters.get(id);
      if(r) {
        upcoming+=r.upcoming; today+=r.today; completed+=r.completed;
        if(r.nextEnd) refreshAt=Math.min(refreshAt,+r.nextEnd);
      } else if(completedStatuses.includes(a.interviewStatus)) completed++;
      if(!["Closed","Completed","Rejected","Cancelled"].includes(a.stage))
        due += [a.followUp,!a.campusDriveId && a.deadline,a.assessmentDate,!entries && a.offerDeadline].filter(Boolean).length;
      if(entries) {
        received+=entries.length;
        for(const o of entries) if(o.acceptanceDeadline && (!o.acceptanceStatus || o.acceptanceStatus==="Pending")) due++;
      } else if(a.stage==="Offer" && !a.hasTrackedOffer) received++;
    }
    res.json({...base,refreshAt,counts:[items.length,upcoming,received,due+upcoming],interviewCounts:{upcoming,today,completed}});
  };
}
