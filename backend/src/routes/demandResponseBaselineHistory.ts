import { Router, type NextFunction, type Request, type Response } from "express";
import { getBaselineHistory } from "../lib/demandResponseBaselineHistory.js";

export const demandResponseBaselineHistoryRouter = Router();

demandResponseBaselineHistoryRouter.get(
  "/:meter_id/baseline-history",
  (req: Request, res: Response, next: NextFunction) => {
    try {
      const meterId = req.params.meter_id;
      const history = getBaselineHistory(meterId);
      return res.json({ success: true, meterId, history });
    } catch (error) {
      return next(error);
    }
  },
);
