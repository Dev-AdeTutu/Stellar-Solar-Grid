import { Router } from "express";
import { queryAdminAudit } from "../lib/auditTrail.js";
import { requireAdminKey } from "../middleware/adminAuth.js";

export const adminAuditRouter = Router();
adminAuditRouter.use(requireAdminKey);

adminAuditRouter.get("/audit-log", (req, res) => {
  const read = (key: string) => typeof req.query[key] === "string" ? req.query[key] as string : undefined;
  const limit = Number(read("limit") ?? 100);
  const cursor = Number(read("cursor"));
  const rows = queryAdminAudit({
    actor: read("actor"),
    action: read("action"),
    from: read("from"),
    to: read("to"),
    limit: Number.isFinite(limit) ? limit : 100,
    cursor: Number.isFinite(cursor) ? cursor : undefined,
  });
  const nextCursor = rows.length === 0 ? null : String(rows[rows.length - 1].id);
  res.json({ rows, nextCursor, limit: Math.min(Math.max(Number.isFinite(limit) ? limit : 100, 1), 10_000) });
});
