/**
 * Microgrid management (#932).
 *
 *   GET  /api/microgrids                          list microgrids
 *   POST /api/microgrids                          create a microgrid
 *   GET  /api/microgrids/:id                      topology + tie line
 *   POST /api/microgrids/:id/members              add a member meter
 *   DELETE /api/microgrids/:id/members/:meterId   remove a member meter
 *   PUT  /api/microgrids/:id/resources            add/update a local resource
 *   POST /api/microgrids/:id/signal               report a grid signal reading
 *   POST /api/microgrids/:id/island/refresh       re-evaluate island state
 *   POST /api/microgrids/:id/dispatch             run local optimisation
 *   POST /api/microgrids/:id/emergency            trigger an emergency protocol
 *   DELETE /api/microgrids/:id/emergency          clear the emergency
 *   GET  /api/microgrids/:id/metrics              performance metrics
 */
import { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import {
  addMember,
  clearEmergency,
  createMicrogrid,
  dispatch,
  getEmergencyStatus,
  getMetrics,
  getMicrogrid,
  listMicrogrids,
  refreshIslandState,
  removeMember,
  reportGridSignal,
  triggerEmergency,
  upsertResource,
} from "../lib/microgrid.js";

export const microgridRouter = Router();

function handleError(res: any, err: any): void {
  const status = err?.code === "NOT_FOUND" ? 404 : 400;
  res.status(status).json({ error: err?.message ?? "microgrid error" });
}

microgridRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    res.json({ microgrids: listMicrogrids() });
  }),
);

microgridRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const { id, name, members, resources } = req.body as {
      id?: string;
      name?: string;
      members?: string[];
      resources?: any[];
    };
    if (!id) return res.status(400).json({ error: "id is required" });
    res.status(201).json(createMicrogrid({ id, name, members, resources }));
  }),
);

microgridRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const grid = getMicrogrid(req.params.id);
    if (!grid) return res.status(404).json({ error: "Microgrid not found" });
    res.json(grid);
  }),
);

microgridRouter.post(
  "/:id/members",
  asyncHandler(async (req, res) => {
    const { meterId } = req.body as { meterId?: string };
    if (!meterId) return res.status(400).json({ error: "meterId is required" });
    try {
      res.json(addMember(req.params.id, meterId));
    } catch (err) {
      handleError(res, err);
    }
  }),
);

microgridRouter.delete(
  "/:id/members/:meterId",
  asyncHandler(async (req, res) => {
    try {
      res.json(removeMember(req.params.id, req.params.meterId));
    } catch (err) {
      handleError(res, err);
    }
  }),
);

microgridRouter.put(
  "/:id/resources",
  asyncHandler(async (req, res) => {
    const resource = req.body as any;
    if (!resource?.id || !resource?.kind) {
      return res.status(400).json({ error: "resource id and kind are required" });
    }
    try {
      res.json(upsertResource(req.params.id, resource));
    } catch (err) {
      handleError(res, err);
    }
  }),
);

microgridRouter.post(
  "/:id/signal",
  asyncHandler(async (req, res) => {
    const { meterId, frequencyHz, voltageV } = req.body as {
      meterId?: string;
      frequencyHz?: number;
      voltageV?: number;
    };
    if (!meterId || typeof frequencyHz !== "number" || typeof voltageV !== "number") {
      return res.status(400).json({ error: "meterId, frequencyHz and voltageV are required" });
    }
    reportGridSignal(meterId, frequencyHz, voltageV);
    res.json({ ok: true });
  }),
);

microgridRouter.post(
  "/:id/island/refresh",
  asyncHandler(async (req, res) => {
    try {
      res.json(refreshIslandState(req.params.id));
    } catch (err) {
      handleError(res, err);
    }
  }),
);

microgridRouter.post(
  "/:id/dispatch",
  asyncHandler(async (req, res) => {
    try {
      res.json(dispatch(req.params.id));
    } catch (err) {
      handleError(res, err);
    }
  }),
);

microgridRouter.post(
  "/:id/emergency",
  asyncHandler(async (req, res) => {
    const reason = typeof req.body?.reason === "string" ? req.body.reason : "manual emergency";
    try {
      res.json(triggerEmergency(req.params.id, reason));
    } catch (err) {
      handleError(res, err);
    }
  }),
);

microgridRouter.delete(
  "/:id/emergency",
  asyncHandler(async (req, res) => {
    try {
      res.json(clearEmergency(req.params.id));
    } catch (err) {
      handleError(res, err);
    }
  }),
);

microgridRouter.get(
  "/:id/emergency",
  asyncHandler(async (req, res) => {
    try {
      res.json(getEmergencyStatus(req.params.id));
    } catch (err) {
      handleError(res, err);
    }
  }),
);

microgridRouter.get(
  "/:id/metrics",
  asyncHandler(async (req, res) => {
    try {
      res.json(getMetrics(req.params.id));
    } catch (err) {
      handleError(res, err);
    }
  }),
);
