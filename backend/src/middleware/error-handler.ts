import type { NextFunction, Request, Response } from "express";
import { env } from "../config/env.js";

export function notFoundHandler(_request: Request, response: Response): void {
  response.status(404).json({ error: "Route not found", code: "NOT_FOUND" });
}

export function errorHandler(
  error: Error,
  _request: Request,
  response: Response,
  _next: NextFunction
): void {
  if (env.NODE_ENV !== "test") {
    console.error(error);
  }

  response.status(500).json({
    error: "Internal server error",
    code: "INTERNAL_SERVER_ERROR"
  });
}

