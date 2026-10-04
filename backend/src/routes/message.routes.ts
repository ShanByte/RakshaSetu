import { Router } from "express";
import {
  sendMessage,
  getMessages,
  acknowledgeMessages
} from "../controllers/message.controller.js";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/auth.js";

export const messageRouter = Router();

// Send Encrypted Signal Message
messageRouter.post("/api/v1/messages", requireAuth, asyncHandler(sendMessage));
messageRouter.post("/messages", requireAuth, asyncHandler(sendMessage));

// Get Encrypted Signal Messages for Authenticated User
messageRouter.get("/api/v1/messages", requireAuth, asyncHandler(getMessages));
messageRouter.get("/messages", requireAuth, asyncHandler(getMessages));

// Acknowledge Delivered Encrypted Messages
messageRouter.post("/api/v1/messages/ack", requireAuth, asyncHandler(acknowledgeMessages));
messageRouter.post("/messages/ack", requireAuth, asyncHandler(acknowledgeMessages));
