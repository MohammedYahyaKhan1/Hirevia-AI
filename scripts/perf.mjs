import { chromium } from "playwright-core";
import { MongoClient, ObjectId } from "mongodb";
import { createServer } from "node:http";
import { once } from "node:events";
import { collections, ensureIndexes } from "../server/auth.js";
import { createApp } from "../server/app.js";
import { fakeMailbox } from "../server/mail.js";

const baseline = process.argv.includes("--baseline");
const client = new MongoClient(process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/shortlane_test");
const db = collections(client.db(),"perf_"+crypto.randomUUID()+"_");
const mailbox = fakeMailbox();
const app = createApp(db,crypto.randomUUID(),mailbox,null,"ab".repeat(32));
const server = createServer(app);
const sockets = app.locals.attachSockets(server);
let browser;
const median = values => values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
try {
  await ensureIndexes(db);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const url = "http://127.0.0.1:"+server.address().port;
  let cookies=[];
  async function send(path,body) {
    const res = await fetch(url+"/api/"+path,{method:body?"POST":"GET",headers:{
      "Content-Type":"application/json","X-Shortlane":"1",cookie:cookies.join("; ")},body:JSON.stringify(body)});
    if(!res.ok) throw Error(path+" "+res.status);
    if(res.headers.getSetCookie().length) cookies=res.headers.getSetCookie().map(c=>c.split(";")[0]);
    return res;
  }
  const user = await (await send("auth/register",{email:"bench@example.org",password:crypto.randomUUID()})).json();
  await send("auth/verify-email",{code:mailbox.messages.at(-1).code});
  const ownerId = new ObjectId(user.id);
  const now = Date.now();
  const apps=Array.from({length:1500},(_,i)=>({_id:new ObjectId(),ownerId,company:"Company "+i,role:"Engineer",
    stage:["Applied","Interview","Screening"][i%3],version:1,notes:"Interview preparation ".repeat(12),
    followUp:i%5===0?new Date(now+i*3600000).toISOString().slice(0,10):"",tags:["campus"],source:"Campus",
    appliedDate:"2026-01-01",updatedAt:new Date(now-i*60000),createdAt:new Date(now-i*60000),history:[]}));
  await db.applications.insertMany(apps);
  await db.interviews.insertMany(apps.map((a,i)=>({ownerId,applicationId:a._id,round:"Technical "+i,
    status:i%4?"Scheduled":"Completed",start:new Date(now+(i+1)*3600000),end:new Date(now+(i+2)*3600000),timeZone:"UTC"})));
  await db.notifications.insertMany(apps.map((a,i)=>({ownerId,seq:i+1,title:a.company,body:"Application update",
    category:"applicationUpdates",createdAt:a.createdAt,hidden:false,readAt:null})));
  await db.users.updateOne({_id:ownerId},{$set:{notificationSeq:1500}});
  const summary = baseline?"applications/dashboard":"applications/summary?timeZone=UTC";
  const list = "applications?page=1&limit=10";
  for(const path of [summary,list,"notifications?limit=30",baseline?"interviews":"interviews?page=1&limit=25"]) {
    const samples=[];
    let bytes,encoding;
    for(let i=0;i<12;i++) {
      const t=performance.now(), res=await send(path), raw=await res.text();
      const data=JSON.parse(raw);
      if(path===summary && (data.interviewCounts.upcoming!==1125 || (data.total??data.items.length)!==1500)) throw Error("Incorrect summary");
      bytes=Buffer.byteLength(raw);
      encoding=res.headers.get("content-encoding");
      if(i) samples.push(performance.now()-t);
    }
    console.log(path,{ms:median(samples).toFixed(2),decodedBytes:bytes,encoding});
  }
  const query=()=>db.applications.find({ownerId},{projection:{history:0}}).sort({updatedAt:-1,_id:-1}).limit(baseline?1500:10);
  const stats=(await query().explain("executionStats")).executionStats;
  const times=[];
  for(let i=0;i<11;i++){const start=performance.now(); await query().toArray(); times.push(performance.now()-start);}
  console.log("Mongo application read",{ms:median(times).toFixed(2),docs:stats.totalDocsExamined,keys:stats.totalKeysExamined,serverMs:stats.executionTimeMillis});
  for (const [name,cursor] of [
    ["page",db.applications.find({ownerId}).sort({updatedAt:-1,_id:-1}).limit(10)],
    ["notification cursor",db.notifications.find({ownerId,seq:{$lt:1000}}).sort({seq:-1}).limit(30)],
    ["rounds",db.interviews.find({ownerId,status:"Scheduled",start:{$gte:new Date()}}).sort({start:1}).limit(25)]
  ]) {
    const explain=await cursor.explain("executionStats");
    const stats=explain.executionStats;
    console.log(name,{docs:stats.totalDocsExamined,keys:stats.totalKeysExamined,
      index:JSON.stringify(explain.queryPlanner.winningPlan).match(/"indexName":"([^"]+)"/)?.[1]});
  }
  if(!process.argv.includes("--api-only")) {
    browser=await chromium.launch({channel:"chrome",headless:true});
    if(process.argv.includes("--smoke")) {
      const context=await browser.newContext({serviceWorkers:"block"});
      await context.addCookies(cookies.map(c=>({name:c.split("=")[0],value:c.slice(c.indexOf("=")+1),url})));
      const page=await context.newPage();
      page.setDefaultTimeout(7000);
      const failures=[];
      page.on("pageerror",e=>failures.push(e.message.slice(0,110)));
      page.on("response",r=>{if(r.status()>=400) failures.push([r.status(),new URL(r.url()).pathname]);});
      await page.goto(url);
      await page.locator(".row-actions").first().waitFor();
      async function checkWidths(view) {
        for(const width of [390,768,1366]) {
          await page.setViewportSize({width,height:850});
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
          const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
          if(overflow>1) failures.push({view,width,overflow});
        }
      }
      await checkWidths("applications");
      await page.getByRole("button",{name:"Next",exact:true}).click();
      await page.getByText("Page 2 of 150",{exact:true}).waitFor();
      await page.locator(".metric").nth(1).click();
      await page.locator(".placement-row").first().waitFor();
      await page.locator(".metric").nth(3).click();
      await page.locator(".placement-row").first().waitFor();
      for(const view of ["interviews","offers","campus","notifications","mockInterviews","analyzer","emailUpdates","coverLetters","careerFeedback","analytics","jobs","recommendations","companies","skillGap","reminders","goals","documents","extension","security","settings","prep"]) {
        await page.goto(url+"/?smoke="+view+"#view="+view);
        await page.waitForLoadState("networkidle");
        if(await page.locator(".app-error").count()) failures.push(view);
        if(view==="interviews") await page.locator(".fc-event").first().waitFor();
        if(view==="prep") {
          await page.getByRole("tab",{name:/Coding/i}).click();
          await page.locator(".cm-editor").first().waitFor();
        }
        await checkWidths(view);
        console.log("route",view,await page.locator("h1").first().textContent({timeout:1500}).catch(()=>""));
      }
      await context.close();
      if(failures.length) throw Error(JSON.stringify(failures));
    } else {
    const results=[];
    for(let i=0;i<5;i++){
      const context=await browser.newContext({serviceWorkers:"block"});
      await context.addCookies(cookies.map(c=>({name:c.split("=")[0],value:c.slice(c.indexOf("=")+1),url})));
      const page=await context.newPage();
      const requests=[];
      page.on("pageerror",err=>console.log("page error",err.message.slice(0,120)));
      page.on("request",r=>requests.push(new URL(r.url()).pathname));
      await page.goto(url);
      await page.locator(".row-actions").first().waitFor({timeout:12000});
      const ready=await page.evaluate(()=>performance.now());
      await page.waitForTimeout(1200);
      if(!i) console.log(requests);
      results.push([requests.length,ready,await page.evaluate(()=>performance.getEntriesByName("first-contentful-paint")[0]?.startTime)]);
      await context.close();
    }
    console.log("Cold requests / first row ms / FCP ms", [0,1,2].map(i=>median(results.map(r=>r[i]))));
    }
  }
} finally {
  await browser?.close();
  sockets.close();
  server.close();
  await Promise.all(Object.values(db).map(c=>c.drop().catch(e=>{if(e.code!==26)throw e;})));
  await client.close();
}
