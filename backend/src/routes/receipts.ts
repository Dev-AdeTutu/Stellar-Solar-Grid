import { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { getReceipt, readReceiptPdf } from "../lib/receipts.js";
import { resendPaymentInvoice } from "../lib/billing.js";

export const receiptsRouter = Router();
export const invoiceRouter = Router();

invoiceRouter.post("/:meterId/invoice/resend", asyncHandler(async (req, res) => {
  const meterId = String(req.params.meterId);
  const paymentId = typeof req.body?.paymentId === "string" ? req.body.paymentId : undefined;
  const sent = await resendPaymentInvoice(meterId, paymentId);
  if (!sent) return res.status(404).json({ error: "Invoice not found or billing email is not configured", code: "INVOICE_NOT_FOUND" });
  return res.json({ sent: true, meterId, paymentId: paymentId ?? null });
}));

receiptsRouter.get("/:paymentId", asyncHandler(async (req, res) => {
  const paymentId = String(req.params.paymentId);
  const pdf = readReceiptPdf(paymentId);
  if (!pdf) return res.status(404).json({ error: "Receipt not found", code: "RECEIPT_NOT_FOUND" });
  res.type("application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename=receipt-${paymentId}.pdf`);
  return res.send(pdf);
}));

export default receiptsRouter;
