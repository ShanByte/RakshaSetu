import { loadEnv } from "../config/env.js";
import { logger } from "../config/logger.js";
import { createDatabasePool, verifySchemaConformance } from "../db/pool.js";
import { createGatewayServer } from "./app.js";

async function main(): Promise<void> {
  const env = loadEnv();
  logger.info("Initializing RakshaSetu WebSocket Gateway...");

  const pool = createDatabasePool(env.DATABASE_URL, env.DB_POOL_MAX);

  try {
    await verifySchemaConformance(pool);
  } catch (err) {
    logger.fatal({ err }, "Schema conformance check failed on startup. Exiting.");
    await pool.end();
    process.exit(1);
  }

  const server = createGatewayServer(env, pool);
  const port = await server.start(env.PORT);
  logger.info({ port }, "Gateway server initialized and ready.");

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Graceful shutdown initiated...");
    try {
      await server.stop();
      await pool.end();
      logger.info("Shutdown completed successfully.");
      process.exit(0);
    } catch (err) {
      logger.error({ err }, "Error during graceful shutdown");
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

if (process.env.NODE_ENV !== "test") {
  main().catch((err) => {
    logger.fatal({ err }, "Unhandled fatal error in gateway main");
    process.exit(1);
  });
}
