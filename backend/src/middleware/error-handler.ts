import type { NextFunction, Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { ZodError } from "zod";
import { env } from "../config/env.js";
import { AppError } from "../errors/app-error.js";

export function notFoundHandler(_request: Request, response: Response): void {
  response.status(404).json({ error: "Route not found", code: "NOT_FOUND" });
}

export function errorHandler(
  error: Error,
  _request: Request,
  response: Response,
  _next: NextFunction
): void {
  if (error instanceof AppError) {
    response.status(error.statusCode).json({ error: error.message, code: error.code });
    return;
  }

  if (error instanceof ZodError) {
    response.status(400).json({ error: "Invalid request data", code: "VALIDATION_ERROR" });
    return;
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    response.status(409).json({ error: "A record with these values already exists", code: "CONFLICT" });
    return;
  }

  if (error instanceof SyntaxError && "status" in error && (error as { status: number }).status === 400) {
    response.status(400).json({ error: "Malformed JSON payload", code: "BAD_REQUEST" });
    return;
  }

  if (env.NODE_ENV !== "test") {
    console.error(error);
  }

  response.status(500).json({
    error: "Internal server error",
    code: "INTERNAL_SERVER_ERROR"
  });
}
