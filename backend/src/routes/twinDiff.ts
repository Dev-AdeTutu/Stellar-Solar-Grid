/**
 * GET /api/meters/:id/twin/diff — compare a meter's digital twin (shadow
 * `desired` state) with what the live meter last `reported` (#1309).
 */
import { Router } from "express";
import { computeTwinDiff } from "../lib/twinDiff.js";

export const twinDiffRouter = Router();

twinDiffRouter.get("/:id/twin/diff", (req, res) => {
  res.json(computeTwinDiff(req.params.id));
});
