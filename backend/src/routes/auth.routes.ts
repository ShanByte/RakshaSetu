import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { register } from "../controllers/registration.controller.js";
import { asyncHandler } from "../middleware/async-handler.js";

export const authRouter = Router();

const registerLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many registration attempts. Please try again later.", code: "RATE_LIMITED" }
});

authRouter.post("/register", registerLimiter, asyncHandler(register));
