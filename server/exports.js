import { createRequire } from "node:module";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { analyticsData } from "./analytics.js";
import { calendarDate, searchPlan } from "./search.js";
import { stages } from "../fields.js";

const font = createRequire(import.meta.url).resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf");
const cap = 1000;
const date = value => typeof value === "string" && calendarDate(value) ? new Date(value) : null;
// Never pass an object supplied by a record to ExcelJS (objects can represent formulas).
const text = value => typeof value === "string" ? value.replace(/[\x00-\x1f]/g, " ") : "";
const table = (name, headings, widths, rows) => ({ name, headings, widths, rows });
const summary = rows => table("Summary", ["Metric", "Value"], [42, 28], rows);

function applications(items, excel) {
  const totals = stages.map(stage => [stage, items.filter(item => item.stage === stage).length]);
  const headings = ["Company", "Role", "Stage", "Applied", "Follow-up", "Priority", "Source"];
  const widths = [32, 35, 16, 16, 16, 14, 24];
  if (excel) {
    headings.push("Deadline", "First response", "Interview", "Closed reason", "Tags", "Requisition ID", "Job URL");
    widths.push(16, 19, 16, 18, 48, 28, 65);
  }
  const rows = items.map(a => {
    const row = [text(a.company), text(a.role), text(a.stage), date(a.appliedDate),
      date(a.followUp), text(a.priority), text(a.source)];
    if (excel) row.push(date(a.deadline), date(a.firstResponseDate), text(a.interviewStatus),
      text(a.closedReason), Array.isArray(a.tags) ? a.tags.map(text).join(", ") : "",
      text(a.requisitionId), text(a.jobUrl));
    return row;
  });
  const detail = table("Applications", headings, widths, rows);
  return excel ? [summary([["Applications", items.length], ...totals]), detail] : [detail];
}

function analyticsTables(data) {
  const s = data.summary;
  const breakdown = (name, label, rows) => table(name, [label, "Applications"], [35, 22],
    rows.map(row => [text(row.label) || "Not recorded", row.count]));
  const performance = (name, label, rows) => table(name,
    [label, "Applications", "Shortlisted", "Interviews", "Offers"], [44, 18, 18, 18, 16],
    rows.map(r => [text(r.label) || "Not recorded", r.applications, r.shortlisted, r.interviews, r.offers]));
  return [
    summary([
      ["Applications", s.applications], ["Applied from", date(data.from)], ["Applied through", date(data.to)],
      ["Undated across all dates", data.undated], ["Incomplete history", s.missingHistory],
      ["Ever shortlisted", s.shortlisted], ["Interviews reached", s.interviews], ["Offers reached", s.offers],
      ["Shortlisted (%)", s.shortlistRate], ["Interviews (%)", s.interviewRate], ["Offers (%)", s.offerRate],
      ["Scheduled", s.scheduled], ["Attended", s.attended], ["Recorded responses", s.responses],
      ["Mean days to first response", s.meanDays],
    ]),
    breakdown("Monthly", "Month", data.monthly),
    breakdown("Stage mix", "Stage", data.stageMix),
    breakdown("Closed reasons", "Reason", data.closedReasons),
    performance("Companies", "Company", data.companies),
    performance("Sources", "Source", data.sources),
  ];
}

async function workbook(res, tables, salary) {
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true });
  if (salary) tables[0].rows.push(["Target minimum (INR/year)", salary.min], ["Target maximum (INR/year)", salary.max]);
  for (const { name, headings, widths, rows } of tables) {
    const sheet = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
    sheet.columns = widths.map(width => ({ width }));
    const header = sheet.addRow(headings);
    header.height = 24;
    header.eachCell(cell => {
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF152445" } };
      cell.alignment = { vertical: "middle" };
    });
    header.commit();
    for (const values of rows) {
      const row = sheet.addRow(values);
      let lines = 1;
      row.eachCell((cell, i) => {
        cell.alignment = { wrapText: true, vertical: "top" };
        if (cell.value instanceof Date) cell.numFmt = "yyyy-mm-dd";
        if (typeof cell.value === "string")
          lines = Math.max(lines, Math.ceil(cell.value.length / (widths[i-1] * 0.7)));
        if (name === "Summary" && i === 2 && typeof cell.value === "number") {
          if (values[0].endsWith("(INR/year)")) cell.numFmt = '"INR" #,##0';
          else if (!Number.isInteger(cell.value)) cell.numFmt = "0.00";
        }
      });
      row.height = Math.min(405, lines * 17 + 5);
      row.commit();
    }
    sheet.commit();
  }
  await book.commit();
}

function pdf(res, tables, count) {
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 0, autoFirstPage: false });
  doc.on("error", error => res.destroy(error));
  doc.pipe(res);
  doc.font(font);
  let page = 0, y = Infinity;
  for (const { name, headings, widths, rows } of tables) {
    const total = widths.reduce((a, b) => a + b);
    const sizes = widths.map(w => 780 * w / total);
    function line(values, header = false, alternate = false) {
      const strings = values.map(v => v instanceof Date ? v.toISOString().slice(0, 10)
        : typeof v === "number" ? String(Number(v.toFixed(2))) : v || "-");
      doc.fontSize(9);
      const height = Math.max(...strings.map((s,i) => doc.heightOfString(s, { width: sizes[i]-12 }))) + 11;
      if (!header && y + height > 565) start();
      if (header || alternate) doc.rect(30, y, 780, height).fill(header ? "#243961" : "#eef3fb");
      doc.fillColor(header ? "#ffffff" : "#172443").fontSize(9);
      let x = 30;
      strings.forEach((s,i) => {
        doc.text(s, x+6, y+5, { width: sizes[i]-12 });
        x += sizes[i];
      });
      y += height;
    }
    function start() {
      doc.addPage();
      doc.fillColor("#2944ac").fontSize(15).text("Hirevia AI  /  " + name, 30, 23);
      doc.fontSize(10).text(count + " applications     |     Page " + (++page), 550, 27, { width: 260, align: "right" });
      y = 55;
      line(headings, true);
    }
    if (y > 460) start();
    else {
      doc.fontSize(13).fillColor("#2944ac").text(name, 30, y+14);
      y += 36;
      line(headings, true);
    }
    if (!rows.length) line(["No records"]);
    rows.forEach((row,i) => line(row, false, i % 2 === 0));
  }
  doc.end();
}

export function installExports(app, collection) {
  app.get("/api/exports/:kind/:format", async (req, res) => {
    const { kind, format } = req.params;
    const { salary, ...query } = req.query;
    const excel = format === "xlsx";
    const invalid = error => res.status(400).json({ error });
    if (!["applications", "analytics"].includes(kind) || (!excel && format !== "pdf") ||
        (salary !== undefined && (!excel || salary !== "1"))) return invalid("Invalid export options.");
    let count, tables;
    if (kind === "applications") {
      const plan = searchPlan(req, query);
      if (plan.error) return invalid(plan.error);
      const items = await collection.aggregate([
        { $match: { ownerId: req.ownerId } }, ...plan.rows, { $limit: cap + 1 },
        { $project: { _id: 0, company: 1, role: 1, stage: 1, appliedDate: 1, followUp: 1,
          priority: 1, source: 1, deadline: 1, firstResponseDate: 1, interviewStatus: 1,
          closedReason: 1, tags: 1, requisitionId: 1, jobUrl: 1 } },
      ]).toArray();
      count = items.length;
      if (count <= cap) tables = applications(items, excel);
    } else {
      const data = await analyticsData(collection, req.ownerId, query, cap);
      if (data.error) return invalid(data.error);
      count = data.summary.applications;
      if (count <= cap) tables = analyticsTables(data);
    }
    if (count > cap) return res.status(413).json({ error: "Narrow the filters to 1,000 applications or fewer." });
    if (!count) return invalid("No applications match these filters.");
    const range = salary && req.user.profile?.salaryRange;
    if (salary && (!Number.isFinite(range?.min) || !Number.isFinite(range?.max)))
      return invalid("Set your salary range in Settings or uncheck the salary option.");
    res.set("Cache-Control", "private, no-store").attachment("hirevia-ai-" + kind + "." + format);
    await app.locals.audit?.record({
      req, actorId: req.ownerId, actorEmail: req.user?.email, actorRole: req.user?.role || "student",
      scope: "personal", category: "export", action: "export." + kind,
      targetType: "export", targetId: format, outcome: "success",
      metadata: { format, count, includeSalary: Boolean(salary) },
    });
    if (excel) await workbook(res, tables, range);
    else pdf(res, tables, count);
  });
}
