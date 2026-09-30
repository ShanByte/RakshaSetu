import type { NextFunction, Request, Response } from "express";
import type { UserRole } from "@prisma/client";
import { AppError } from "../errors/app-error.js";

export function requireRole(role: UserRole) {
  return (request: Request, _response: Response, next: NextFunction): void => {
    if (request.auth?.role !== role) {
      next(new AppError(403, "FORBIDDEN", "You do not have permission to perform this action"));
      return;
    }

    next();
  };
}
