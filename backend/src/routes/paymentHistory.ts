/**
 * GET /api/meters/:id/payments?limit=20&cursor=  (#1411)
 */
import { Router, Request, Response } from "express";
import { listPayments } from "../lib/paymentHistory.js";

export const paymentHistoryRouter = Router();

paymentHistoryRouter.get("/:id/payments", (req: Request, res: Response) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const cursor = typeof req.query.cursor === "string" && req.query.cursor ? req.query.cursor : undefined;
  if (cursor && !/^\d+$/.test(cursor)) return res.status(400).json({ error: "invalid cursor" });
  res.json(listPayments(req.params.id, limit, cursor));
});
