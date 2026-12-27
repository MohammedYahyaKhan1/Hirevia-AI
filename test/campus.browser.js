import assert from "node:assert/strict";
import { seedDemo } from "../server/demo.js";

export async function checkCampus(t, fixture) {
 const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
 const { url, account, credentials, send, mailbox, db } = fixture;
 await seedDemo(db);
 await account("register", credentials, 201);
 await send("POST", "/auth/verify-email", {code: mailbox.messages.at(-1).code});
 const browser = await chromium.launch({channel:"chrome",headless:true});
 t.after(()=>browser.close());
 const page=await (await browser.newContext()).newPage();
 page.setDefaultTimeout(10000);
 const errors=[];
 page.on("pageerror", e=>errors.push(e.message));
 page.on("console", m=>{if(m.type()==="error") errors.push(m.text())});
 page.on("response", r=>{if(r.status()>=400) errors.push(r.url()+" "+r.status())});
 page.on("dialog",dialog=>dialog.accept());
 const base = new URL(url).origin;
 const ctx=page.context();
 const auth=async action=>{
 const response=await ctx.request.post(url+"/auth/"+action,{headers:{"X-Shortlane":"1"},data:{email:credentials.email.trim(),password:credentials.password}});
 assert.equal(response.status(),action==="logout"?204:200);
 };
 await auth("login");
 const visit=()=>page.goto(base+"/#view=campus");
 await visit();
 const btn=name=>page.getByRole("button",{name,exact:true});
 const click=name=>btn(name).click();
 const dialog=page.locator("dialog.demo-modal");
 const close=()=>click("Close details");
 try {
 const peer=await ctx.newPage();
 peer.setDefaultTimeout(5000);
 await peer.goto(base);
 await peer.locator(".metric b").first().getByText("0").waitFor();
 await click("Start demo");
 await peer.locator(".metric b").first().getByText("7").waitFor();
 await page.bringToFront();
 await btn("Drives (15)").waitFor();
 for(const width of [1280,768,375]){
 await page.setViewportSize({width,height:850});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,"overflow at "+width);
 console.log(width,await page.evaluate(()=>[document.documentElement.scrollWidth,...[...document.querySelectorAll("*")].filter(e=>e.getBoundingClientRect().right>innerWidth+2&&!e.closest(".demo-track")).slice(0,5).map(e=>[e.tagName,e.className,e.offsetWidth])]));
 }
 await page.waitForFunction(()=>[...document.querySelectorAll(".demo-logo")].every(img=>img.naturalWidth>0));
 await click("Pause announcements");
 await page.locator(".demo-track button").first().click();
 await dialog.waitFor();
 await close();
 await click("Resume announcements");
 await click("Bookmark TCS Systems Engineer");
 await click("Saved");
 await btn("Remove bookmark TCS Systems Engineer").waitFor();
 await click("Remove bookmark TCS Systems Engineer");
 await page.getByText("No drives match these filters.").waitFor();
 await click("All");
 await click("View Details TCS Systems Engineer");
 await dialog.getByText("Check Eligibility").click();
 await dialog.getByText("Eligible · Demo student").waitFor();
 await dialog.getByText("Apply Now").click();
 await dialog.getByText(/Current status/).waitFor();
 await close();
 await peer.locator(".metric b").first().getByText("8").waitFor();
 await peer.close();
 await click("Drive Messages (17 unread)");
 await page.locator(".demo-mail button").first().click();
 await btn("Mark as Unread").waitFor();
 await click("Star");
 await btn("Unstar").waitFor();
 await click("Archive");
 await click("Archived");
 await page.locator(".demo-mail button").first().click();
 await click("Unarchive");
 await click("Starred");
 await page.locator(".demo-mail button").first().click();
 await click("Delete");
 await click("Mark All as Read");
 await btn("Drive Messages (0 unread)").waitFor();
 await click("Simulate new drive");
 await btn("Drive Messages (1 unread)").waitFor();
 await click("View dashboard");
 await page.locator(".metric b").first().getByText("8").waitFor();
 assert.deepEqual(await page.locator(".metric b").allTextContents(),["8","1","1","3"]);
 await page.reload();
 await page.locator(".metric b").first().getByText("8").waitFor();
 await page.locator(".row-actions").first().getByText("Track").click();
 await close();
 await page.goto("about:blank");
 await auth("logout");
 await auth("login");
 await visit();
 await btn("Drive Messages (1 unread)").waitFor();
 await click("Reset Demo Data");
 await btn("Drive Messages (16 unread)").waitFor();
 await page.getByLabel("Company or role",{exact:true}).fill("Amazon");
 assert.equal(await page.locator(".demo-card").count(),2);
 await page.getByRole("combobox",{name:"Eligibility"}).selectOption("Ineligible");
 assert.equal(await page.locator(".demo-card").count(),1);
 await click("Clear filters");
 await page.getByRole("combobox",{name:"Sort"}).selectOption("Highest package");
 assert.match(await page.locator(".demo-card").first().innerText(),/26 LPA/);
 await click("Drive Messages (16 unread)");
 for(const [subject,action,expected] of [
  ["Assessment invitation","View Assessment","90 minutes"],["Interview invitation","View Interview Details","60 minutes"],
  ["Selection confirmation","View Results","Selected"],["Offer letter received","View Offer","Sample offer"],
  ["Document verification","View Required Documents","College ID"],["Eligibility notification","Check Eligibility","Ineligible"]
 ]){
  await page.getByLabel("Search messages").fill(subject);
  await page.locator(".demo-mail button").first().click();
  await dialog.getByText(action,{exact:true}).click();
  await dialog.locator(".demo-detail").getByText(new RegExp(expected)).first().waitFor();
  await close();
 }
 await page.getByLabel("Search messages").fill("");
 await click("Important");
 assert.ok(await page.locator(".demo-mail").count()>0);
 await click("Unread");
 assert.equal(await page.locator(".demo-mail").count(),10);
 assert.deepEqual(errors,[]);
 }catch(e){console.log(errors,(await page.locator("body").innerText()).slice(0,750));throw e;}
}
