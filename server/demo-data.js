import { DateTime } from "luxon";

// Offsets are calendar days in the student's zone, materialized on first use or reset.
export const catalog = [
  ["tcs","TCS","Systems Engineer",7,"Chennai",6,0,4,"","Java, SQL, Linux","Maintain payment services and automate reconciliation for retail clients."],
  ["infosys","Infosys","Digital Specialist Engineer",9.5,"Mysuru",7,1,5,"","Python, REST, Git","Build integration APIs and test releases for cloud migrations."],
  ["wipro","Wipro","Cloud Engineer",8,"Pune",7,-4,2,"Interview scheduled","AWS, Linux, Bash","Provision cloud environments and investigate service alerts."],
  ["accenture","Accenture","Associate Software Engineer",6.5,"Bengaluru",6.5,-2,1,"Assessment scheduled","JavaScript, SQL, testing","Deliver accessible interfaces for enterprise workflows."],
  ["cognizant","Cognizant","Programmer Analyst",6,"Kolkata",6,-1,3,"Shortlisted","C#, SQL, REST","Develop reporting tools and support production releases."],
  ["capgemini","Capgemini","Data Engineer",7.5,"Mumbai",7,-2,2,"Applied","Spark, Python, ETL","Build daily data pipelines and check warehouse quality."],
  ["deloitte","Deloitte","Risk Analyst",10,"Hyderabad",7.5,-8,-2,"Selected","Excel, SQL, Power BI","Review controls and build dashboards for audit teams."],
  ["amazon","Amazon","Software Development Engineer",26,"Bengaluru",9,3,7,"","Algorithms, Java, distributed systems","Design fault-tolerant order tracking services."],
  ["techm","Tech Mahindra","Network Engineer",5,"Noida",6,-5,-1,"Rejected","TCP/IP, Linux, routing","Troubleshoot managed networks and document incidents."],
  ["hcl","HCL Technologies","Graduate Engineer",6.8,"Noida",6.5,-7,-2,"Offer received","Java, Spring, Docker","Build and deploy internal platforms with the delivery team."],
  ["tcsqa","TCS","Quality Engineer",5.5,"Pune",6,-1,2,"","Selenium, Java, CI","Maintain regression suites for mobile banking."],
  ["infsec","Infosys","Security Analyst",8,"Hyderabad",7,2,6,"Postponed","SIEM, Python, Linux","Review alerts and document risk controls."],
  ["wiproqa","Wipro","Test Engineer",5,"Chennai",6,3,8,"Cancelled","JUnit, API testing","Write integration tests for insurance products."],
  ["deloittebi","Deloitte","Business Analyst",11,"Mumbai",7,4,9,"","Excel, Power BI, SQL","Model sales forecasts and present findings to clients."],
  ["amazonbi","Amazon","Business Intelligence Engineer",18,"Hyderabad",7.5,5,10,"","SQL, Python, statistics","Measure delivery performance and improve forecasting."],
  ["hclnew","HCL Technologies","Platform Engineer",9,"Pune",7,6,11,"","Go, Linux, Kubernetes","Improve observability and deployment tooling for cloud services."],
];

export const messages = [
  ["tcs","Registration reminder","Submit your registration before the deadline below. Check your branch and CGPA first.","Apply Now",true],
  ["infosys","New placement drive","Applications are open for the graduate engineering cohort. Review the role and selection stages before registering.","Apply Now"],
  ["capgemini","Registration confirmation","Your registration is recorded. Keep your college ID ready for check-in.","Track Application"],
  ["amazon","Eligibility notification","Your demo CGPA is below the cutoff for this role. Review the eligibility breakdown.","Check Eligibility"],
  ["accenture","Assessment invitation","Your online assessment slot is confirmed. Allow 90 minutes for aptitude and coding.","View Assessment"],
  ["accenture","Assessment reminder","Sign in ten minutes early with your student ID. Test your camera and network beforehand.","View Assessment",true],
  ["cognizant","Shortlisting notification","Your profile cleared the initial screening. Prepare a short project walkthrough for the next round.","View Results"],
  ["wipro","Interview rescheduled","Your original morning slot has moved to the afternoon. The latest confirmed time appears below.","View Interview Details",true],
  ["wipro","Interview invitation","You are invited to a technical panel. Be ready to discuss Linux troubleshooting and your final project.","View Interview Details"],
  ["deloitte","Document verification","Please prepare your academic records for verification. No uploads are needed in this simulation.","View Required Documents"],
  ["deloitte","Selection confirmation","Congratulations! The analyst panel has selected you. The written offer is pending verification.","View Results"],
  ["techm","Rejection notification","Thank you for attending the network round. We will not be moving forward with your application this cycle.","View Results"],
  ["hcl","Offer letter received","Your graduate engineer offer is ready. Review the compensation, location and response deadline.","View Offer",true],
  ["infsec","Drive postponed","The security analyst drive is on hold. Registration will reopen after a revised schedule is published.","View Drive"],
  ["wiproqa","Urgent placement announcement","The testing drive has been cancelled. Please disregard previous venue instructions.","View Drive",true],
  ["deloittebi","New placement drive","Business analyst registrations are open. Candidates should be comfortable presenting data insights.","Apply Now"],
];

export function makeMessage(drive, subject, body, action, important = false, at = Date.now()) {
  return { id: crypto.randomUUID(), driveId: drive.id, subject, body, action, important,
    sender: /reminder|announcement|verification|eligibility/i.test(subject) ? "Placement Cell" : drive.company + " Campus Recruitment",
    eventTime: drive.start, at: new Date(at), read: false, starred: false, archived: false };
}

export function newDemo(template, zone, now = Date.now()) {
  const day = DateTime.fromMillis(now, { zone }).startOf("day");
  const year = day.year + 1;
  const student = { cgpa: 8.2, branch: "CSE", year, backlogs: 0 };
  const drives = template.catalog.map(([id,company,role,lpa,location,min,close,event,status,skills,description]) => {
    const suspended = ["Cancelled","Postponed"].includes(status);
    return { id, company, role, lpa, location, min, year, skills, description,
      branches: min >= 8 ? ["CSE","IT"] : ["CSE","IT","ECE","EEE"], maxBacklogs: min < 7 ? 1 : 0,
      process: ["Profile screening", lpa >= 10 ? "Case study and coding" : "Aptitude and coding", "Technical interview", "HR discussion"],
      deadline: day.plus({ days: close }).endOf("day").toJSDate(),
      start: day.plus({ days: event, hours: id === "wipro" ? 14 : 10 }).toJSDate(),
      status: suspended ? "" : status, hold: suspended ? status : "", saved: false,
      appliedDate: status && !suspended ? day.plus({ days: close - 1 }).toISODate() : null,
      offerDate: status === "Offer received" ? day.minus({ days: 1 }).toISODate() : null,
      offerDeadline: status === "Offer received" ? day.toISODate() : null };
  });
  const inbox = template.messages.map(([id,subject,body,action,important], i) =>
    makeMessage(drives.find(d => d.id === id),subject,body,action,important,now - (i+1)*3600000));
  return { student, zone, drives: drives.slice(0,-1), reserve: drives.at(-1), inbox, enabled: true };
}

export function describeDrive(d, student, now = Date.now()) {
  const eligible = student.cgpa >= d.min && d.branches.includes(student.branch) &&
    student.year === d.year && student.backlogs <= d.maxBacklogs;
  const phase = d.hold || (d.start <= now ? "Completed" : d.deadline <= now ? "Registration closed" : "Registration open");
  return { ...d, eligible, phase, canApply: eligible && phase === "Registration open" && !d.status };
}
