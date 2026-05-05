// PostgreSQL — Source of Truth (transactional).
import { PrismaClient } from "@prisma/client";
import { logger } from "../logger.js";

export const prisma = new PrismaClient({
  log: [
    { emit: "event", level: "warn" },
    { emit: "event", level: "error" },
  ],
});

prisma.$on("warn" as never, (e: { message: string }) => logger.warn({ pg: e }, "prisma warn"));
prisma.$on("error" as never, (e: { message: string }) => logger.error({ pg: e }, "prisma error"));

// Promote SignalMetric to a TimescaleDB hypertable on first connect (idempotent).
// Failure is non-fatal — base PG still works without the extension.
export async function promoteHypertables(): Promise<void> {
  try {
    await prisma.$executeRawUnsafe(`CREATE EXTENSION IF NOT EXISTS timescaledb;`);
    await prisma.$executeRawUnsafe(
      `SELECT create_hypertable('"SignalMetric"', 'bucket', if_not_exists => TRUE, migrate_data => TRUE);`,
    );
    logger.info("timescale hypertable ready: SignalMetric");
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "timescale promotion skipped (extension unavailable)");
  }
}
