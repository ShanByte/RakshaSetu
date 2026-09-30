import { Router } from "express";
import { getAuditLogs } from "../controllers/audit.controller.js";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/auth.js";
import { requireRole } from "../middleware/role.js";

export const auditRouter = Router();

auditRouter.use(requireAuth, requireRole("ADMIN"));
auditRouter.get("/", asyncHandler(getAuditLogs));
