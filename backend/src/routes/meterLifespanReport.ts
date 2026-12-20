import { Router } from "express";
import { createLifespanReportPdf } from "../lib/lifespanReportPdf.js";

export const meterLifespanReportRouter = Router();

meterLifespanReportRouter.get("/:meterId/lifespan/report.pdf", async (req, res) => {
  const meterId = String(req.params.meterId);
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(meterId)) {
    return res.status(400).json({ error: "Invalid meter ID", code: "VALIDATION_ERROR" });
  }

  try {
    const pdf = await createLifespanReportPdf(meterId);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="meter-lifespan-${meterId}.pdf"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(pdf);
  } catch {
    return res.status(500).json({ error: "Unable to generate meter lifespan report", code: "REPORT_GENERATION_FAILED" });
  }
});
