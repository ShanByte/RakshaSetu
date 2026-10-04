import { Router } from "express";
import {
  getApprovedUsers,
  getVerificationQueue,
  reviewVerificationRequest
} from "../controllers/admin.controller.js";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/auth.js";
import { requireRole } from "../middleware/role.js";

export const adminRouter = Router();

adminRouter.use(requireAuth, requireRole("ADMIN"));
adminRouter.get("/verification-queue", asyncHandler(getVerificationQueue));
adminRouter.get("/users", asyncHandler(getApprovedUsers));
adminRouter.post("/approve/:id", asyncHandler(reviewVerificationRequest));
