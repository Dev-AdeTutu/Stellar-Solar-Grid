import { jsPDF } from "jspdf";
import QRCode from "qrcode";
import {
  analyzeFailures,
  getMaintenanceHistory,
  lifespanStatus,
  maintenanceVsReplacement,
  recommend,
} from "./lifespan.js";

const PAGE_WIDTH = 210;
const PAGE_HEIGHT = 297;
const MARGIN = 16;
const LOGO_MAX_BYTES = 1024 * 1024;

type ReportData = ReturnType<typeof buildReportData>;
type LogoImage = { data: string; format: "PNG" | "JPEG" };

function buildReportData(meterId: string, now: Date) {
  const failures = analyzeFailures(meterId);
  const recommendations = recommend(meterId, now);
  const lifespan = lifespanStatus(meterId, now);
  const costBenefit = maintenanceVsReplacement(meterId, now);
  const failureCount = failures.reduce((sum, failure) => sum + failure.count, 0);
  const healthScore = lifespan.designLifeMonths > 0
    ? Math.max(0, Math.min(100, Math.round((lifespan.remainingMonths / lifespan.designLifeMonths) * 100)))
    : 0;

  return { failures, recommendations, lifespan, costBenefit, failureCount, healthScore };
}

function safeText(value: unknown): string {
  return String(value ?? "").replace(/[^\x20-\x7E]/g, "?");
}

function formatDate(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "Date unavailable" : date.toISOString().slice(0, 10);
}

function money(value: number): string {
  return `$${value.toFixed(2)}`;
}

function getPublicBaseUrl(): string {
  const configured = process.env.PUBLIC_BASE_URL?.trim();
  return (configured || "http://localhost:3000").replace(/\/+$/, "");
}

async function loadLogoImage(url: string | undefined): Promise<LogoImage | undefined> {
  if (!url?.trim()) return undefined;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
    const response = await fetch(parsed, { signal: AbortSignal.timeout(3_000), redirect: "error" });
    if (!response.ok) return undefined;
    const contentType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    const format = contentType === "image/png" ? "PNG" : contentType === "image/jpeg" ? "JPEG" : undefined;
    if (!format) return undefined;
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > LOGO_MAX_BYTES) return undefined;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > LOGO_MAX_BYTES) return undefined;
    const validImage = format === "PNG"
      ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    if (!validImage) return undefined;
    return { data: `data:${contentType};base64,${bytes.toString("base64")}`, format };
  } catch {
    // Brand imagery is optional: an unavailable or invalid logo must not make
    // the operational report endpoint fail.
    return undefined;
  }
}

function addHeaderAndFooter(doc: jsPDF, brandName: string, logo: LogoImage | undefined, meterId: string): void {
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    doc.setTextColor(37, 53, 69);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    if (logo) {
      try {
        doc.addImage(logo.data, logo.format, MARGIN, 7, 18, 10, undefined, "FAST");
      } catch {
        // A malformed but correctly typed image is still non-fatal.
      }
    }
    doc.text(safeText(brandName), logo ? MARGIN + 22 : MARGIN, 13.5, { maxWidth: 90 });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(100, 113, 126);
    doc.text(`Meter ${safeText(meterId)}`, PAGE_WIDTH - MARGIN, 13.5, { align: "right" });
    doc.setDrawColor(221, 228, 234);
    doc.line(MARGIN, 19, PAGE_WIDTH - MARGIN, 19);
    doc.line(MARGIN, PAGE_HEIGHT - 14, PAGE_WIDTH - MARGIN, PAGE_HEIGHT - 14);
    doc.setFontSize(7.5);
    doc.text("Meter Lifespan Report", MARGIN, PAGE_HEIGHT - 8);
    doc.text(`Page ${page} of ${pages}`, PAGE_WIDTH - MARGIN, PAGE_HEIGHT - 8, { align: "right" });
  }
}

function addSectionTitle(doc: jsPDF, title: string, y: number): number {
  doc.setTextColor(22, 44, 62);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text(safeText(title), MARGIN, y);
  doc.setDrawColor(28, 139, 115);
  doc.setLineWidth(0.8);
  doc.line(MARGIN, y + 3, MARGIN + 25, y + 3);
  return y + 11;
}

function addWrappedText(doc: jsPDF, text: string, x: number, y: number, width: number, fontSize = 9): number {
  doc.setFont("helvetica", "normal");
  doc.setFontSize(fontSize);
  doc.setTextColor(59, 72, 85);
  const lines = doc.splitTextToSize(safeText(text), width) as string[];
  doc.text(lines, x, y);
  return y + lines.length * (fontSize * 0.42) + 2;
}

function addMetricCard(doc: jsPDF, x: number, y: number, width: number, label: string, value: string, detail: string): void {
  doc.setFillColor(245, 248, 250);
  doc.setDrawColor(228, 234, 238);
  doc.roundedRect(x, y, width, 27, 2, 2, "FD");
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(96, 111, 124);
  doc.text(safeText(label.toUpperCase()), x + 4, y + 7);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.setTextColor(26, 48, 65);
  doc.text(safeText(value), x + 4, y + 15);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(96, 111, 124);
  doc.text(safeText(detail), x + 4, y + 21.5);
}

function addExecutiveSummary(doc: jsPDF, meterId: string, report: ReportData, now: Date): void {
  let y = 34;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(23);
  doc.setTextColor(20, 48, 67);
  doc.text("Meter Lifespan Report", MARGIN, y + 6);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(103, 116, 128);
  doc.text(`Prepared ${formatDate(now)}  |  Meter ID: ${safeText(meterId)}`, MARGIN, y + 14);
  y = 69;

  y = addSectionTitle(doc, "Executive Summary", y);
  const leadingFailure = report.failures[0];
  const summary = report.failureCount === 0
    ? `No recorded failures are currently available for meter ${meterId}. The preventive plan estimates ${report.lifespan.remainingMonths.toFixed(1)} months of remaining service life; scheduled maintenance can help preserve that life.`
    : `${report.failureCount} recorded failure${report.failureCount === 1 ? "" : "s"}${leadingFailure ? `, most commonly ${leadingFailure.cause.replace(/_/g, " ")}` : ""}, have affected this meter. Estimated remaining service life is ${report.lifespan.remainingMonths.toFixed(1)} months. The current financial comparison favors ${report.costBenefit.recommendation} over immediate replacement.`;
  y = addWrappedText(doc, summary, MARGIN, y, 125, 9);
  addMetricCard(doc, MARGIN, y + 3, 55, "Recorded failures", String(report.failureCount), `${report.lifespan.completedActions} maintenance actions completed`);
  addMetricCard(doc, MARGIN + 59, y + 3, 55, "Remaining service life", `${report.lifespan.remainingMonths.toFixed(1)} mo`, `${report.lifespan.ageMonths.toFixed(1)} months in service`);
  addMetricCard(doc, MARGIN + 118, y + 3, 60, "Plan decision", report.costBenefit.recommendation.toUpperCase(), `Est. maintain ${money(report.costBenefit.maintainAnnualCost)}/yr`);

  const scoreY = y + 43;
  addSectionTitle(doc, "Health Score", scoreY);
  const barX = MARGIN;
  const barY = scoreY + 15;
  const barWidth = PAGE_WIDTH - 2 * MARGIN;
  doc.setFillColor(232, 238, 241);
  doc.roundedRect(barX, barY, barWidth, 9, 3, 3, "F");
  const scoreWidth = (barWidth * report.healthScore) / 100;
  if (scoreWidth > 0) {
    const color = report.healthScore >= 70 ? [28, 139, 115] : report.healthScore >= 40 ? [220, 155, 48] : [190, 74, 67];
    doc.setFillColor(color[0], color[1], color[2]);
    doc.roundedRect(barX, barY, Math.max(2, scoreWidth), 9, 3, 3, "F");
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.setTextColor(25, 48, 64);
  doc.text(`${report.healthScore} / 100`, barX, barY + 21);
  const scoreLabel = report.healthScore >= 80 ? "Healthy" : report.healthScore >= 60 ? "Good" : report.healthScore >= 40 ? "Monitor" : "At risk";
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(50, 77, 93);
  doc.text(scoreLabel, PAGE_WIDTH - MARGIN, barY + 20, { align: "right" });
  addWrappedText(doc, "Lifespan health score = remaining service life divided by design life, capped at 100. Recorded failure penalties and completed maintenance extension are reflected in the remaining-life estimate; this is a planning indicator, not an electrical safety certification.", MARGIN, barY + 31, PAGE_WIDTH - 2 * MARGIN, 8);

}

function addMaintenanceTimeline(doc: jsPDF, meterId: string, report: ReportData): void {
  let y = addSectionTitle(doc, "Maintenance Timeline", 34);
  const history = getMaintenanceHistory(meterId);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(38, 60, 76);
  doc.text("Completed maintenance", MARGIN, y + 2);
  y += 10;
  if (!history.length) {
    y = addWrappedText(doc, "No maintenance actions have been recorded for this meter.", MARGIN, y, PAGE_WIDTH - 2 * MARGIN, 8.5) + 2;
  } else {
    const visible = history.slice(-8).reverse();
    doc.setDrawColor(207, 221, 224);
    doc.setLineWidth(0.7);
    doc.line(MARGIN + 2, y - 2, MARGIN + 2, y + visible.length * 10 - 3);
    for (const entry of visible) {
      doc.setFillColor(28, 139, 115);
      doc.circle(MARGIN + 2, y + 1, 1.4, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8.5);
      doc.setTextColor(48, 64, 77);
      doc.text(safeText(entry.title), MARGIN + 8, y + 1.5);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(100, 113, 126);
      doc.text(formatDate(entry.completedAt), PAGE_WIDTH - MARGIN, y + 1.5, { align: "right" });
      y += 10;
    }
  }

  y += 8;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(38, 60, 76);
  doc.text("Planned maintenance", MARGIN, y);
  y += 8;
  doc.setFillColor(239, 244, 246);
  doc.rect(MARGIN, y - 4, PAGE_WIDTH - 2 * MARGIN, 9, "F");
  doc.setFontSize(7);
  doc.setTextColor(77, 93, 106);
  doc.text("DUE", MARGIN + 3, y + 1.5);
  doc.text("ACTION", MARGIN + 30, y + 1.5);
  doc.text("INTERVAL", PAGE_WIDTH - MARGIN - 3, y + 1.5, { align: "right" });
  y += 10;
  const dueItems = [...report.recommendations].sort((a, b) => a.nextDueAt.localeCompare(b.nextDueAt));
  for (const item of dueItems) {
    const due = Date.parse(item.nextDueAt);
    const status = due <= Date.now() ? "Due" : formatDate(item.nextDueAt);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.7);
    doc.setTextColor(54, 69, 81);
    doc.text(status, MARGIN + 3, y);
    doc.text(safeText(item.title), MARGIN + 30, y, { maxWidth: 112 });
    doc.text(`Every ${item.intervalDays} days`, PAGE_WIDTH - MARGIN - 3, y, { align: "right" });
    doc.setDrawColor(234, 238, 241);
    doc.line(MARGIN, y + 3, PAGE_WIDTH - MARGIN, y + 3);
    y += 9;
  }
}

function addRoiChart(doc: jsPDF, report: ReportData): void {
  let y = addSectionTitle(doc, "Maintenance ROI", 34);
  y = addWrappedText(doc, `Projected annual maintenance ROI is ${(report.costBenefit.maintenanceRoi * 100).toFixed(1)}%. Bars show each action's estimated annual net return as a percentage of its annual cost; estimates are based on recorded repair costs and the preventive-maintenance model.`, MARGIN, y, PAGE_WIDTH - 2 * MARGIN, 8.5);
  y += 5;
  const chartX = 95;
  const chartWidth = PAGE_WIDTH - MARGIN - chartX - 7;
  const centerX = chartX + chartWidth / 2;
  const values = report.recommendations.map((item) => item.roi * 100);
  const maxMagnitude = Math.max(100, ...values.map(Math.abs));
  const scale = (chartWidth / 2 - 4) / maxMagnitude;
  const rowHeight = 24;
  const rowsY = y + 7;

  doc.setDrawColor(142, 156, 166);
  doc.setLineWidth(0.5);
  doc.line(centerX, rowsY - 2, centerX, rowsY + rowHeight * report.recommendations.length - 2);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(98, 111, 122);
  doc.text("Negative", chartX, rowsY - 6);
  doc.text("0", centerX, rowsY - 6, { align: "center" });
  doc.text("Positive", chartX + chartWidth, rowsY - 6, { align: "right" });

  report.recommendations.forEach((item, index) => {
    const rowY = rowsY + index * rowHeight;
    const value = item.roi * 100;
    const barLength = Math.min(Math.abs(value) * scale, chartWidth / 2 - 4);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.6);
    doc.setTextColor(52, 68, 81);
    const label = doc.splitTextToSize(safeText(item.title), chartX - MARGIN - 7) as string[];
    doc.text(label.slice(0, 2), MARGIN, rowY + 1);
    const barX = value >= 0 ? centerX : centerX - barLength;
    doc.setFillColor(value >= 0 ? 28 : 190, value >= 0 ? 139 : 74, value >= 0 ? 115 : 67);
    doc.roundedRect(barX, rowY - 5, Math.max(barLength, 1), 8, 1.5, 1.5, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(56, 69, 81);
    const labelX = value >= 0 ? Math.min(barX + barLength + 2, chartX + chartWidth - 1) : Math.max(barX - 2, centerX + 1);
    doc.text(`${value.toFixed(0)}%`, labelX, rowY + 1, { align: value >= 0 ? "left" : "right" });
    doc.setDrawColor(234, 238, 241);
    doc.line(MARGIN, rowY + 9, PAGE_WIDTH - MARGIN, rowY + 9);
  });

  const noteY = rowsY + report.recommendations.length * rowHeight + 8;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(40, 61, 77);
  doc.text("Maintenance vs replacement", MARGIN, noteY);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(69, 83, 95);
  doc.text(`Recommendation: ${report.costBenefit.recommendation}  |  Maintenance plan: ${money(report.costBenefit.maintainAnnualCost)}/year  |  Replacement annualized: ${money(report.costBenefit.replaceAnnualizedCost)}/year`, MARGIN, noteY + 8, { maxWidth: PAGE_WIDTH - 2 * MARGIN });
  doc.text(`Estimated remaining life: ${report.costBenefit.remainingYears.toFixed(1)} years`, MARGIN, noteY + 17);
}

function addRecommendations(doc: jsPDF, report: ReportData): void {
  let y = addSectionTitle(doc, "Recommendations", 34);
  y = addWrappedText(doc, "Actions are ranked by modeled impact. Prioritize items with a recorded failure history and verify site-specific safety procedures before servicing equipment.", MARGIN, y, PAGE_WIDTH - 2 * MARGIN, 8.5) + 4;

  report.recommendations.forEach((item, index) => {
    if (y > PAGE_HEIGHT - 40) {
      doc.addPage();
      y = addSectionTitle(doc, "Recommendations (continued)", 34);
    }
    doc.setFillColor(index % 2 === 0 ? 247 : 255, index % 2 === 0 ? 249 : 255, index % 2 === 0 ? 250 : 255);
    doc.roundedRect(MARGIN, y - 4, PAGE_WIDTH - 2 * MARGIN, 27, 2, 2, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(36, 58, 74);
    doc.text(`${index + 1}. ${safeText(item.title)}`, MARGIN + 4, y + 2);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.4);
    doc.setTextColor(82, 96, 108);
    const detail = `${item.failureCount} related failures  |  Every ${item.intervalDays} days  |  ${money(item.cost)} per action`;
    doc.text(safeText(detail), MARGIN + 4, y + 8);
    doc.text(`Annual savings ${money(item.expectedAnnualSavings)}  |  Annual cost ${money(item.annualCost)}  |  ROI ${(item.roi * 100).toFixed(1)}%`, MARGIN + 4, y + 14);
    doc.setFont("helvetica", "bold");
    doc.text(`Next due ${formatDate(item.nextDueAt)}`, PAGE_WIDTH - MARGIN - 4, y + 2, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.text(`Impact score ${item.impactScore.toFixed(2)}`, PAGE_WIDTH - MARGIN - 4, y + 8, { align: "right" });
    y += 29;
  });

  if (report.recommendations.length === 0) {
    addWrappedText(doc, "No maintenance recommendations are available.", MARGIN, y, PAGE_WIDTH - 2 * MARGIN, 8.5);
  }
  const causes = report.failures.slice(0, 3).map((failure) => `${failure.cause.replace(/_/g, " ")} (${failure.count})`).join(", ");
  if (causes) {
    y += 2;
    addWrappedText(doc, `Most observed failure causes: ${causes}. Addressing these recurring causes should be the first review priority.`, MARGIN, y, PAGE_WIDTH - 2 * MARGIN, 8);
  }
}

/** Generate a branded, multi-page, meter-specific lifespan report PDF. */
export async function createLifespanReportPdf(meterId: string, now = new Date()): Promise<Buffer> {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const report = buildReportData(meterId, now);
  const brandName = process.env.BRAND_NAME?.trim() || "SolarGrid";
  const logo = await loadLogoImage(process.env.BRAND_LOGO_URL);

  doc.setProperties({
    title: `Meter Lifespan Report - ${meterId}`,
    subject: "Meter health, maintenance timeline and ROI analysis",
    author: brandName,
    creator: "Stellar Solar Grid",
  });

  addExecutiveSummary(doc, meterId, report, now);
  // QR generation is asynchronous; draw it before leaving the cover page.
  // The helper starts the QR promise above, but explicitly awaiting here keeps
  // the image embedded deterministically in the generated PDF.
  const qr = await QRCode.toDataURL(`${getPublicBaseUrl()}/meters/${encodeURIComponent(meterId)}`, { type: "image/png", width: 256, margin: 1 });
  doc.addImage(qr, "PNG", PAGE_WIDTH - MARGIN - 36, 32, 36, 36, undefined, "FAST");
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(94, 107, 119);
  doc.text("Scan to view meter", PAGE_WIDTH - MARGIN - 18, 68, { align: "center" });
  doc.addPage();
  addMaintenanceTimeline(doc, meterId, report);
  doc.addPage();
  addRoiChart(doc, report);
  doc.addPage();
  addRecommendations(doc, report);
  addHeaderAndFooter(doc, brandName, logo, meterId);

  return Buffer.from(doc.output("arraybuffer"));
}
