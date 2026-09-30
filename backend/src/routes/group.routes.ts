import { Router } from "express";
import {
  addGroupMember,
  createGroup,
  getGroupMemberKey,
  getGroups,
  removeGroupMember
} from "../controllers/group.controller.js";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/auth.js";
import { requireRole } from "../middleware/role.js";

export const groupRouter = Router();

groupRouter.use(requireAuth);

groupRouter.get("/", asyncHandler(getGroups));
groupRouter.post("/", requireRole("ADMIN"), asyncHandler(createGroup));
groupRouter.post("/:id/members", requireRole("ADMIN"), asyncHandler(addGroupMember));
groupRouter.get("/:id/members/:userId/key", asyncHandler(getGroupMemberKey));
groupRouter.delete("/:id/members/:userId", requireRole("ADMIN"), asyncHandler(removeGroupMember));
