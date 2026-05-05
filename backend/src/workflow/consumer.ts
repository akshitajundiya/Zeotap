// The Consumer side of the pipeline.
//
// Reads "ingest-batch" jobs from BullMQ → for each signal in the batch:
//   1. Ask the Debouncer whether to create-or-link.
//   2. If link → bump signalCount, append SignalRef, refresh active TTL.
//   3. If create → open a new Incident, dispatch alerts via Strategy router,
//      bind active key for this component.
//   4. Update raw Mongo doc with the resolved incidentId (back-link).
//   5. Update the dashboard hot-cache + publish a WS update.
//
// Concurrency:
//   - BullMQ worker concurrency = 8 (tunable). Per-component races are handled by
//     Postgres optimistic locking (version column) + a Redis-bound active key.
//   - We use Prisma transactions for the create-or-link mutation so signalCount
//     stays consistent under contention.

import { Worker, type Job } from "bullmq";
import { config } from "../config.js";
import { redisQueue, redis, redisPub, DASH_KEY, PUBSUB_INCIDENT } from "../db/redis.js";
import { prisma } from "../db/prisma.js";
import { RawSignal } from "../db/mongo.js";
import { logger } from "../logger.js";
import { withRetry } from "../util/retry.js";
import type { ComponentType, Severity } from "../types.js";
import { Debouncer } from "./debouncer.js";
import { AlertRouter } from "./alertStrategy.js";
import { SIGNAL_QUEUE } from "../ingest/producer.js";

interface RefPayload {
  mongoId: string;
  componentId: string;
  componentType: ComponentType;
  severity: Severity;
  receivedAt: number;
  message: string;
}

const debouncer = new Debouncer(redis);

// Track per-process throughput for the metrics ticker (consumer-side).
export const consumerStats = {
  processedTotal: 0,
  createdIncidents: 0,
  linkedSignals: 0,
  failedJobs: 0,
};

async function refreshDashboardCache(): Promise<void> {
  // Lightweight refresh: top 50 active incidents sorted by severity then recency.
  const active = await prisma.incident.findMany({
    where: { state: { not: "CLOSED" } },
    orderBy: [{ severity: "asc" }, { lastSeenAt: "desc" }],
    take: 50,
    include: { rca: true },
  });
  await redis.set(DASH_KEY, JSON.stringify(active), "EX", 30);
  await redisPub.publish(PUBSUB_INCIDENT, JSON.stringify({ type: "dashboard:update" }));
}

// Severity ranking: P0 highest. Used to upgrade an incident if a worse signal arrives.
function severityRank(s: Severity): number {
  return { P0: 0, P1: 1, P2: 2, P3: 3 }[s];
}
function maxSeverity(a: Severity, b: Severity): Severity {
  return severityRank(a) <= severityRank(b) ? a : b;
}

async function processSignal(ref: RefPayload): Promise<void> {
  const decision = await debouncer.observe(ref.componentId, ref.receivedAt);

  if (decision.incidentId) {
    // LINK PATH — increment count and refs in a single transaction.
    await withRetry(
      () =>
        prisma.$transaction(async (tx) => {
          const inc = await tx.incident.findUnique({ where: { id: decision.incidentId! } });
          if (!inc) {
            // Active key pointed at a stale id (e.g. operator force-closed) — fall through to create.
            await debouncer.clearActive(ref.componentId);
            return null;
          }
          if (inc.state === "CLOSED") {
            await debouncer.clearActive(ref.componentId);
            return null;
          }
          const newSeverity = maxSeverity(inc.severity, ref.severity);
          // updateMany supports arbitrary where clauses → idiomatic optimistic locking in Prisma.
          const updRes = await tx.incident.updateMany({
            where: { id: inc.id, version: inc.version },
            data: {
              signalCount: { increment: 1 },
              lastSeenAt: new Date(ref.receivedAt),
              severity: newSeverity,
              version: { increment: 1 },
            },
          });
          if (updRes.count !== 1) {
            // Lost the optimistic race → throw so withRetry retries the whole tx.
            throw new Error("version_conflict");
          }
          await tx.signalRef.create({
            data: {
              incidentId: inc.id,
              mongoId: ref.mongoId,
              receivedAt: new Date(ref.receivedAt),
              severity: ref.severity,
            },
          });
          return inc.id;
        }),
      { attempts: 4, baseMs: 50 },
    ).then(async (linkedId) => {
      if (!linkedId) {
        // recurse once into create path — debouncer was cleared above
        await processSignal(ref);
        return;
      }
      await debouncer.refreshActive(ref.componentId);
      await RawSignal.updateOne({ _id: ref.mongoId }, { $set: { incidentId: linkedId } });
      consumerStats.linkedSignals++;
    });
    return;
  }

  // CREATE PATH — new incident.
  const created = await withRetry(
    () =>
      prisma.$transaction(async (tx) => {
        const inc = await tx.incident.create({
          data: {
            componentId: ref.componentId,
            componentType: ref.componentType,
            severity: ref.severity,
            title: ref.message.slice(0, 140),
            firstSeenAt: new Date(ref.receivedAt),
            lastSeenAt: new Date(ref.receivedAt),
            signalCount: 1,
          },
        });
        await tx.signalRef.create({
          data: {
            incidentId: inc.id,
            mongoId: ref.mongoId,
            receivedAt: new Date(ref.receivedAt),
            severity: ref.severity,
          },
        });
        return inc;
      }),
    { attempts: 4, baseMs: 50 },
  );

  await debouncer.bindActive(ref.componentId, created.id);
  await RawSignal.updateOne({ _id: ref.mongoId }, { $set: { incidentId: created.id } });

  // Strategy-routed alert dispatch — log + persist on the incident.
  const outcomes = await AlertRouter.dispatchAll({
    incidentId: created.id,
    componentId: created.componentId,
    componentType: created.componentType as ComponentType,
    severity: created.severity as Severity,
    title: created.title,
    signalCount: 1,
  });
  await prisma.incident.update({
    where: { id: created.id },
    data: { alertsDispatched: outcomes as unknown as object },
  });

  consumerStats.createdIncidents++;
}

async function processBatch(job: Job<{ refs: RefPayload[] }>): Promise<void> {
  const refs = job.data.refs ?? [];
  // Per-job sequential per-component to keep create/link race-free; different components in parallel.
  const buckets = new Map<string, RefPayload[]>();
  for (const r of refs) {
    if (!buckets.has(r.componentId)) buckets.set(r.componentId, []);
    buckets.get(r.componentId)!.push(r);
  }
  await Promise.all(
    [...buckets.values()].map(async (group) => {
      for (const r of group) {
        try {
          await processSignal(r);
          consumerStats.processedTotal++;
        } catch (err) {
          consumerStats.failedJobs++;
          logger.error(
            { err: (err as Error).message, ref: r },
            "signal processing failed (after retries)",
          );
        }
      }
    }),
  );
  await refreshDashboardCache();

  // Time-series aggregation row — written best-effort, never blocks the job.
  void writeMetricsBucket(refs).catch((err) =>
    logger.warn({ err: (err as Error).message }, "metrics write failed"),
  );
}

async function writeMetricsBucket(refs: RefPayload[]): Promise<void> {
  if (refs.length === 0) return;
  const buckets = new Map<string, { componentId: string; componentType: ComponentType; bucket: Date; count: number }>();
  for (const r of refs) {
    const bucketTs = new Date(Math.floor(r.receivedAt / 60_000) * 60_000); // 1-min buckets
    const key = `${bucketTs.toISOString()}|${r.componentId}`;
    const existing = buckets.get(key);
    if (existing) existing.count++;
    else buckets.set(key, { componentId: r.componentId, componentType: r.componentType, bucket: bucketTs, count: 1 });
  }
  await Promise.all(
    [...buckets.values()].map((b) =>
      prisma.signalMetric.create({ data: b }).catch(() => undefined),
    ),
  );
}

let worker: Worker | null = null;

export function startConsumer(): void {
  if (worker) return;
  worker = new Worker<{ refs: RefPayload[] }>(
    SIGNAL_QUEUE,
    processBatch,
    {
      connection: redisQueue,
      concurrency: 8,
      autorun: true,
    },
  );
  worker.on("failed", (job, err) =>
    logger.error({ jobId: job?.id, err: err.message }, "worker job failed"),
  );
  worker.on("error", (err) => logger.error({ err: err.message }, "worker error"));
  logger.info("consumer worker started");
}

export async function stopConsumer(): Promise<void> {
  if (worker) await worker.close();
  worker = null;
}
