import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { login, logout, refreshToken, requestOtp } from "../controllers/auth.controller.js";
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

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === "test" ? 100 : 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many login attempts. Please try again later.", code: "RATE_LIMITED" }
});

const requestOtpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === "test" ? 100 : 3,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many OTP requests. Please try again later.", code: "RATE_LIMITED" }
});

authRouter.post("/register", registerLimiter, asyncHandler(register));
authRouter.post("/request-otp", requestOtpLimiter, asyncHandler(requestOtp));
authRouter.post("/login", loginLimiter, asyncHandler(login));
authRouter.post("/refresh-token", asyncHandler(refreshToken));
authRouter.post("/logout", asyncHandler(logout));
