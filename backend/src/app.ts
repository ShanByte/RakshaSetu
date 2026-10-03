import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env } from "./config/env.js";
import { AppError } from "./errors/app-error.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { adminRouter } from "./routes/admin.routes.js";
import { auditRouter } from "./routes/audit.routes.js";
import { authRouter } from "./routes/auth.routes.js";
import { groupRouter } from "./routes/group.routes.js";
import { healthRouter } from "./routes/health.routes.js";
import { prekeyRouter } from "./routes/prekey.routes.js";
import { messageRouter } from "./routes/message.routes.js";

export function createApp(): express.Express {
  const app = express();

  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || env.CORS_ORIGINS.includes(origin)) {
          callback(null, true);
          return;
        }

        callback(new AppError(403, "CORS_FORBIDDEN", "Origin is not allowed by CORS policy"));
      },
      credentials: true
    })
  );
  app.use(express.json({ limit: "1mb" }));
  app.use(healthRouter);
  app.use(authRouter);
  app.use(prekeyRouter);
  app.use(messageRouter);
  app.use("/admin", adminRouter);
  app.use("/groups", groupRouter);
  app.use("/audit-log", auditRouter);
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
