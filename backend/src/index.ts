// Entry point. Wires together: Fastify app, ingestion producer, consumer worker,
// dashboard cache refresh, websocket fan-out, and graceful shutdown.

import Fastify from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";

import { config } from "./config.js";
import { logger } from "./logger.js";
import { connectMongo } from "./db/mongo.js";
import { promoteHypertables, prisma } from "./db/prisma.js";
import { redis } from "./db/redis.js";
import { producer } from "./ingest/producer.js";
import { startConsumer, stopConsumer } from "./workflow/consumer.js";
import { registerRoutes, attachErrorHandler } from "./api/routes.js";
import { registerWebsocket } from "./api/websocket.js";
import { startMetricsTicker, stopMetricsTicker } from "./observability/ticker.js";

async function main(): Promise<void> {
  await connectMongo();
  await promoteHypertables();

  const app = Fastify({
    logger: false,                           // we use pino directly
    trustProxy: true,                        // honor X-Forwarded-For for IP-bound limits
    bodyLimit: 4 * 1024 * 1024,              // 4 MB — big enough for batches
    disableRequestLogging: true,
  });

  await app.register(cors, { origin: config.CORS_ORIGIN });
  // Per-IP rate limit on top of the global producer-side limiter.
  await app.register(rateLimit, {
    max: 5000,                               // generous; the producer enforces global ceiling
    timeWindow: "1 second",
    keyGenerator: (req) => {
      const fwd = req.headers["x-forwarded-for"];
      if (typeof fwd === "string") return fwd.split(",")[0]?.trim() ?? req.ip;
      return req.ip;
    },
    errorResponseBuilder: () => ({ statusCode: 429, error: "Too Many Requests" }),
  });
  await app.register(websocket);

  attachErrorHandler(app);
  await registerRoutes(app);
  await registerWebsocket(app);

  producer.start();
  startConsumer();
  startMetricsTicker();

  await app.listen({ host: "0.0.0.0", port: config.PORT });
  logger.info({ port: config.PORT }, "ims-backend listening");

  // ── Graceful shutdown ────────────────────────────────────────────
  let shuttingDown = false;
  const shutdown = async (sig: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ sig }, "shutdown initiated");
    stopMetricsTicker();
    try {
      await app.close();
      await producer.stop();
      await stopConsumer();
      await prisma.$disconnect();
      await redis.quit();
    } catch (err) {
      logger.error({ err: (err as Error).message }, "error during shutdown");
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("unhandledRejection", (err) =>
    logger.error({ err: (err as Error)?.message ?? err }, "unhandledRejection"),
  );
}

main().catch((err) => {
  logger.error({ err: (err as Error).message, stack: (err as Error).stack }, "fatal");
  process.exit(1);
});
