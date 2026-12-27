import { demoApplication, offerDecision } from "./tracking.js";
import { openStatuses } from "../interviewRounds.js";
﻿import { DateTime, IANAZone } from "luxon";
import { ObjectId } from "mongodb";

function examples(zone) {
  const now = DateTime.now().setZone(zone);
  const today = now.startOf("day");
  const at = (days,hour,minute=0) => today.plus({days}).set({hour,minute}).toJSDate();
  const application = (company, role, status) => ({ company, role, status, applied:today.minus({days:3}).toISODate() });
  const interview = (company,days,hour) => ({...application(company,"Systems Engineer","Interview"),
    scheduled:at(days,hour),round:"Technical",mode:"Online · 60 minutes", preparation:"Bring your college ID and prepare a project walkthrough."});
  const drive = (company,days) => ({company,role:"Graduate Engineer",deadline:at(days,23,59),status:"Open",
    eligibility:"Class of " + (today.year+1) + " · CSE, IT or ECE · 6.5 CGPA or above", location:"Pune", package:"₹7 LPA"});
  const records = [
    ["Interview Reminder – TCS","Your technical interview is scheduled for tomorrow at 10:00 AM.","View Interview",interview("TCS",1,10),"interviews"],
    ["New Placement Drive – Infosys","Registration is open for the " + (today.year+1) + " graduate recruitment drive.","View Drive",drive("Infosys",5)],
    ["Assessment Invitation – Accenture","Your online assessment is scheduled for today at 4:00 PM.","View Assessment",
      {...application("Accenture","Associate Software Engineer","Assessment"),scheduled:at(0,16),format:"Aptitude and coding · 90 minutes · Online"},"reminders"],
    ["Application Shortlisted – Deloitte","Your application for the Analyst position has been shortlisted.","View Application",application("Deloitte","Analyst","Shortlisted")],
    ["Offer Received – Cognizant","You have received a sample offer for the Graduate Trainee position.","View Offer",
      {...application("Cognizant","Graduate Trainee","Offer pending"),package:"₹8.5 LPA",location:"Chennai",deadline:at(4,17)}],
    ["Registration Closing Soon – Wipro","Registration closes today at 11:59 PM.","Apply Now",drive("Wipro",0),"reminders"],
    ["Application Rejected – Amazon","Your application status has been updated.","View Details",application("Amazon","Software Engineer","Rejected after technical review")],
    ["Interview Rescheduled – Capgemini","Your technical interview has moved to a new date.","View Updated Schedule",interview("Capgemini",3,14),"interviews"],
    ["Document Verification – HCL","Prepare your required academic documents before the deadline.","View Documents",
      {company:"HCL Technologies",documents:"College ID, semester transcripts, degree certificate and updated résumé. No uploads required.",deadline:at(2,17)},"reminders"],
    ["Application Submitted – Tech Mahindra","Your sample application has been submitted successfully.","Track Application",application("Tech Mahindra","Network Engineer","Submitted")],
    ["Pending Follow-up","You have three applications requiring follow-up.","View Pending Applications",
      {applications:[application("TCS","QA Engineer","Request feedback"),application("Infosys","Analyst","Confirm test date"),application("Deloitte","Consultant","Follow up with HR")]},"reminders"],
    ["New Email Received","A new recruitment email is available in your demo inbox.","View Email",
      {from:"Campus Cell <placements@example.invalid>",subject:"Technical panel invitation",message:"Your application passed screening. Please prepare a five-minute project demonstration for the technical panel."}],
    ["Profile Incomplete","Complete your placement profile to improve eligibility matching.","Complete Profile","settings","goals"],
    ["Interview Preparation Reminder","You have an upcoming interview. Practice a mock test.","Start Practice","prep","goals"],
    ["Weekly Application Summary","Review applications, interviews and offers from this week.","View Analytics","analytics","goals"],
  ];
  return records.map(([title,body,action,target,category="applicationUpdates"],i) => ({
    title,body,category,action,demo:true,important:[0,2,4,5,7,8].includes(i),
    ...(typeof target === "string" ? {link:"/#view="+target} : {sample:target,demoZone:zone}),
    createdAt: i<8 ? new Date(Math.max(+today, +now.minus({minutes:5+i*17}))) : at(i<12 ? -1 : -3,21-i),
    dedupeKey:"demo:inbox:"+i,readAt:null,hidden:false,
  }));
}

export function installInbox(app,db,service) {
  const base="/api/notifications";
  const { users,notifications }=db;
  app.post(base+"/demo",async(req,res)=>{
    if (!service.demoEnabled) return res.status(404).json({error:"Demos require development mode."});
    const {zone,reset=false}=req.body || {};
    if (typeof zone!=="string" || !IANAZone.isValidZone(zone) || typeof reset!=="boolean")
      return res.status(400).json({error:"Invalid demo settings."});
    const ownerId=req.ownerId;
    const records=examples(zone);
    if (reset) await notifications.deleteMany({ownerId,demo:true});
    if (!await notifications.findOne({ownerId,demo:true})) {
      const user=await users.findOneAndUpdate({_id:ownerId},{$inc:{notificationSeq:records.length}},
        {returnDocument:"after",projection:{notificationSeq:1}});
      await notifications.bulkWrite(records.map((record,i)=>({updateOne:{
        filter:{ownerId,dedupeKey:record.dedupeKey},
        update:{$setOnInsert:{...record,ownerId,seq:user.notificationSeq-i}},upsert:true,
      }})));
    }
    service.emit(ownerId,"notification:reload",{});
    res.json({ok:true});
  });

  app.patch(base+"/:notifId",async(req,res)=>{
    if (!ObjectId.isValid(req.params.notifId)) return res.status(400).json({error:"Invalid notification ID."});
    const ownerId=req.ownerId;
    const filter={_id:new ObjectId(req.params.notifId),ownerId,hidden:{$ne:true}};
    const {action}=req.body || {};
    let patch;
    switch(action) {
      case "unread": patch={readAt:null}; break;
      case "star": case "unstar": patch={starred:action==="star"}; break;
      case "dismiss": patch={archived:true,readAt:new Date()}; break;
      case "save": patch={starred:true}; break;
      case "archive": case "restore": patch={archived:action==="archive"}; break;
      case "accept": {
        const alert=await notifications.findOne({...filter,offerId:{$exists:true},demo:{$ne:true}});
        if (!alert || !ObjectId.isValid(alert.offerId)) return res.status(404).json({error:"Offer unavailable."});
        const key={_id:new ObjectId(alert.offerId),ownerId};
        const offer=await db.offers.findOne(key);
        if (!offer || !await db.applications.findOne({_id:offer.applicationId,ownerId}))
          return res.status(404).json({error:"Offer unavailable."});
        if (offer.acceptanceStatus && !["Pending","Accepted"].includes(offer.acceptanceStatus))
          return res.status(409).json({error:"Review this decision in Offers."});
        const updated=offer.acceptanceStatus==="Accepted" ? offer :
          await db.offers.findOneAndUpdate({...key,version:offer.version ?? null},
            {$set:{acceptanceStatus:"Accepted",updatedAt:new Date()},$inc:{version:1}},{returnDocument:"after"});
        if (!updated) return res.status(409).json({error:"Offer changed. Review it in Offers."});
        await offerDecision(app,db,updated);
        patch={decision:"Accepted",readAt:new Date()};
        break;
      }
      case "apply": {
        if (!service.demoEnabled) return res.sendStatus(403);
        const demo=await notifications.findOne({...filter,demo:true,"sample.status":{$in:["Open","Applied"]},
          "sample.role":{$type:"string"},"sample.deadline":{$type:"date"}});
        if (!demo || (demo.sample.status==="Open" && demo.sample.deadline<=new Date()))
          return res.status(404).json({error:"Demo drive unavailable or closed."});
        const record=await demoApplication(app,db,demo,demo.demoZone || req.user.profile?.timeZone || "UTC");
        patch={"sample.status":"Applied","sample.applied":record.createdAt,applicationId:String(record._id),
          action:"Track Application",body:"Demo registration saved in Applications. No information was sent.",readAt:new Date()};
        break;
      }
      default: return res.status(400).json({error:"Unknown notification action."});
    }
    const doc=await notifications.findOneAndUpdate(filter,{$set:patch},{returnDocument:"after"});
    if (!doc) return res.status(404).json({error:"Notification unavailable or registration already closed."});
    const result={notification:service.publicNotification(doc),unreadCount:await service.unreadCount(ownerId)};
    service.emit(ownerId,"notification:changed",result);
    res.json(result);
  });
}

export async function submitted(app,record) {
  await app.locals.notifications?.notify({ownerId:record.ownerId,applicationId:record._id,category:"applicationUpdates",
    title:"Application submitted – "+record.company,body:record.role+" has been added to your tracker.",
    link:"/#view=applications",dedupeKey:"submitted:"+record._id,skipEmail:true}).catch(()=>{});
}

export async function announceDrive(app,db,drive) {
  if (drive.status!=="open") return;
  const students=db.memberships.find({institutionId:drive.institutionId,status:"active",role:"student"});
  for await (const student of students) {
    await app.locals.notifications.notify({ownerId:student.userId,category:"applicationUpdates",
      title:"New placement drive – "+drive.companyName,body:drive.role+" is open for registration.",
      driveId:String(drive._id),link:"/#view=campus",dedupeKey:"drive:"+drive._id,skipEmail:true});
  }
}

// Called on an authenticated student's periodic check. Never send mail from this scan.
export async function checkDeadlines(db,service,user,now=new Date()) {
  const ownerId=user._id;
  const today=DateTime.fromJSDate(now,{zone:user.profile?.timeZone || "UTC"}).toISODate();
  const soon={$gt:now,$lte:new Date(+now+86400000)};
  const memberships=await db.memberships.distinct("institutionId",{userId:ownerId,role:"student",status:"active"});
  const alerts=[];
  const notify=(title,body,view,key,applicationId)=>alerts.push({title,body,view,key,applicationId});
  async function flush() {
    const batch=alerts.splice(0);
    if (!batch.length) return;
    const seen=new Set(await db.notifications.distinct("dedupeKey",{ownerId,dedupeKey:{$in:batch.map(a=>a.key)}}));
    for (const {title,body,view,key,applicationId} of batch) {
      if (seen.has(key)) continue;
    await service.notify({ownerId,title,body,applicationId,category:"reminders",important:true,
      ...(view==="campus" && {driveId:key.split(":")[1]}),
      link:"/#view="+view,dedupeKey:key,skipEmail:true,skipPush:true});
    }
  }
  const drives=await db.campusDrives.find({institutionId:{$in:memberships},status:"open",deadline:soon},
    {projection:{companyName:1,role:1,deadline:1}}).toArray();
  const registered=new Set(drives.length ? (await db.driveApplications.distinct("driveId",
    {studentId:ownerId,driveId:{$in:drives.map(d=>d._id)}})).map(String) : []);
  for (const d of drives) {
    if (!registered.has(String(d._id)))
      notify("Registration closing soon – "+d.companyName,d.role+" closes within 24 hours.","campus","closing:"+d._id+":"+Number(d.deadline));
  }
  for await (const a of db.applications.find({ownerId,stage:{$ne:"Closed"},followUp:{$gt:"",$lt:today}},{projection:{company:1,role:1,followUp:1}})) {
    notify("Overdue follow-up – "+a.company,a.role+" was due "+a.followUp+".","applications","overdue:"+a._id+":"+a.followUp,a._id);
    if (alerts.length>=200) await flush();
  }
  const rounds=await db.interviews.find({ownerId,status:{$in:openStatuses},start:soon},
    {projection:{applicationId:1,start:1,round:1}}).toArray();
  const apps=rounds.length ? await db.applications.find({ownerId,_id:{$in:rounds.map(r=>r.applicationId)}},
    {projection:{company:1}}).toArray() : [];
  const byId=new Map(apps.map(a=>[String(a._id),a]));
  for (const i of rounds) {
    const a=byId.get(String(i.applicationId));
    if (a) notify("Upcoming interview – "+a.company,i.round+" starts within 24 hours.","interviews","upcoming:"+i._id+":"+Number(i.start));
  }
  await flush();
}

// Keep approaching deadlines discoverable even while the browser is closed.
export function startInboxChecks(db,service) {
  let running=false, stopped=false;
  async function scan() {
    if (running || stopped) return;
    running=true;
    try {
      const now=new Date();
      const soon={$gt:now,$lte:new Date(+now+86400000)};
      const institutions=await db.campusDrives.distinct("institutionId",{status:"open",deadline:soon});
      const ids=await Promise.all([
        db.memberships.distinct("userId",{institutionId:{$in:institutions},status:"active",role:"student"}),
        db.applications.distinct("ownerId",{stage:{$ne:"Closed"},followUp:{$gt:"",$lt:soon.$lte.toISOString().slice(0,10)}}),
        db.interviews.distinct("ownerId",{status: { $in: openStatuses },start:soon}),
      ]);
      const cursor=db.users.find({_id:{$in:ids.flat()},role:"student",emailVerified:true},{projection:{"profile.timeZone":1}});
      for await (const user of cursor) {
        if (stopped) break;
        await checkDeadlines(db,service,user,now);
      }
    } catch (error) {
      if (!stopped) console.warn("Inbox deadline scan failed",error.name);
    } finally { running=false; }
  }
  const timer=setInterval(scan,300000);
  scan();
  return ()=>{stopped=true;clearInterval(timer);};
}
