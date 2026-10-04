import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { env } from "../config/env.js";
import { login, logout, refreshToken, requestOtp } from "../controllers/auth.controller.js";
import { register } from "../controllers/registration.controller.js";
import { asyncHandler } from "../middleware/async-handler.js";

export const authRouter = Router();

const registerLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  limit: env.RATE_LIMIT_REGISTER_MAX,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many registration attempts. Please try again later.", code: "RATE_LIMITED" }
});

const loginLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  limit: env.RATE_LIMIT_LOGIN_MAX,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many login attempts. Please try again later.", code: "RATE_LIMITED" }
});

const requestOtpLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  limit: env.RATE_LIMIT_OTP_MAX,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => `${req.ip || "unknown"}_${typeof req.body === "object" && req.body && "phone" in req.body ? String(req.body.phone) : ""}`,
  message: { error: "Too many OTP requests. Please try again later.", code: "RATE_LIMITED" }
});

authRouter.post("/register", registerLimiter, asyncHandler(register));
authRouter.post("/api/v1/register", registerLimiter, asyncHandler(register));

authRouter.post("/request-otp", requestOtpLimiter, asyncHandler(requestOtp));
authRouter.post("/api/v1/request-otp", requestOtpLimiter, asyncHandler(requestOtp));

authRouter.post("/login", loginLimiter, asyncHandler(login));
authRouter.post("/api/v1/login", loginLimiter, asyncHandler(login));

authRouter.post("/refresh-token", asyncHandler(refreshToken));
authRouter.post("/api/v1/refresh-token", asyncHandler(refreshToken));

authRouter.post("/logout", asyncHandler(logout));
authRouter.post("/api/v1/logout", asyncHandler(logout));
