import { Router } from "express";
import {
  publishPreKeys,
  getPreKeyBundle,
  replenishPreKeys,
  getPreKeyCount
} from "../controllers/prekey.controller.js";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/auth.js";

export const prekeyRouter = Router();

// Pre-Key Bundle Publishing (both /api/v1/prekeys and /prekeys)
prekeyRouter.post("/api/v1/prekeys", requireAuth, asyncHandler(publishPreKeys));
prekeyRouter.post("/prekeys", requireAuth, asyncHandler(publishPreKeys));

// Pre-Key Availability / Count for authenticated user
prekeyRouter.get("/api/v1/prekeys/count/me", requireAuth, asyncHandler(getPreKeyCount));
prekeyRouter.get("/prekeys/count/me", requireAuth, asyncHandler(getPreKeyCount));

// One-Time Pre-Key Replenishment
prekeyRouter.post("/api/v1/prekeys/replenish", requireAuth, asyncHandler(replenishPreKeys));
prekeyRouter.post("/prekeys/replenish", requireAuth, asyncHandler(replenishPreKeys));

// Pre-Key Bundle Retrieval with atomic OTPK pop
prekeyRouter.get("/api/v1/prekeys/:userId", requireAuth, asyncHandler(getPreKeyBundle));
prekeyRouter.get("/prekeys/:userId", requireAuth, asyncHandler(getPreKeyBundle));
