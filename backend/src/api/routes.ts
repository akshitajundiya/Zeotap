// REST API surface.
//   POST /signals               — single signal ingest
//   POST /signals/batch         — batch ingest (preferred for high-volume clients)
//   GET  /incidents             — paginated, filterable
//   GET  /incidents/:id         — full detail incl. RCA + alerts
//   GET  /incidents/:id/signals — raw Mongo signals for drill-down
//   POST /incidents/:id/transition — state change (RCA validated server-side)
//   POST /incidents/:id/rca     — upsert RCA without transitioning
//   GET  /metrics/throughput    — last 60s rolling throughput per component
//   GET  /metrics               — process-level counters
//   GET  /health                — liveness probe
//   GET  /ready                 — readiness probe

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import mongoose from "mongoose";
import { prisma } from "../db/prisma.js";
import { RawSignal } from "../db/mongo.js";
import { redis, DASH_KEY } from "../db/redis.js";
import { producer } from "../ingest/producer.js";
import { consumerStats } from "../workflow/consumer.js";
import {
  SignalSchema,
  SignalBatchSchema,
  TransitionSchema,
  RcaSchema,
} from "../types.js";
import {
  IllegalTransitionError,
  RcaRequiredError,
  transition as runTransition,
} from "../workflow/states.js";
import { RcaValidator } from "../workflow/rcaValidator.js";

function clientIp(req: FastifyRequest): string | undefined {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string") return fwd.split(",")[0]?.trim();
  return req.ip;
}

// Sentinel error used by the optimistic-locking path so the transaction can
// rollback and the route handler can map cleanly to HTTP 409.
class VersionConflict extends Error {
  constructor() {
    super("version_conflict");
    this.name = "VersionConflict";
  }
}

export async function registerRoutes(app: FastifyInstance): Promise<void> {
  // ── Health & readiness ───────────────────────────────────────────
  app.get("/health", async () => ({
    status: "ok",
    pid: process.pid,
    uptime: process.uptime(),
    ts: new Date().toISOString(),
  }));

  app.get("/ready", async (_req, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      const mongoState = mongoose.connection.readyState; // 1 = connected
      const redisOk = (await redis.ping()) === "PONG";
      const ok = mongoState === 1 && redisOk;
      return reply.code(ok ? 200 : 503).send({
        ok,
        components: { postgres: true, mongo: mongoState === 1, redis: redisOk },
      });
    } catch (err) {
      return reply.code(503).send({ ok: false, error: (err as Error).message });
    }
  });

  // ── Ingestion ────────────────────────────────────────────────────
  app.post("/signals", async (req, reply) => {
    const parsed = SignalSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const accepted = producer.enqueue(parsed.data, clientIp(req));
    if (!accepted)
      return reply
        .code(429)
        .send({ error: "rate limited", available: producer.buffer.size });
    return reply.code(202).send({ accepted: true });
  });

  app.post("/signals/batch", async (req, reply) => {
    const parsed = SignalBatchSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const ip = clientIp(req);
    let accepted = 0;
    let rateLimited = 0;
    for (const s of parsed.data.signals) {
      if (producer.enqueue(s, ip)) accepted++;
      else rateLimited++;
    }
    return reply.code(rateLimited === 0 ? 202 : 207).send({
      accepted,
      rateLimited,
      total: parsed.data.signals.length,
    });
  });

  // ── Incident list ────────────────────────────────────────────────
  const ListQuery = z.object({
    state: z.string().optional(),
    severity: z.string().optional(),
    componentType: z.string().optional(),
    take: z.coerce.number().int().positive().max(200).default(50),
    skip: z.coerce.number().int().nonnegative().default(0),
    fromCache: z.coerce.boolean().optional(),
  });

  app.get("/incidents", async (req, reply) => {
    const q = ListQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: q.error.flatten() });

    // Hot path: dashboard fetches the cached "active" snapshot when filter is default.
    if (
      q.data.fromCache !== false &&
      !q.data.state &&
      !q.data.severity &&
      !q.data.componentType &&
      q.data.skip === 0
    ) {
      const cached = await redis.get(DASH_KEY);
      if (cached) {
        const list = JSON.parse(cached);
        return reply.send({ items: list.slice(0, q.data.take), source: "cache" });
      }
    }

    const where = {
      ...(q.data.state ? { state: q.data.state as never } : {}),
      ...(q.data.severity ? { severity: q.data.severity as never } : {}),
      ...(q.data.componentType ? { componentType: q.data.componentType as never } : {}),
    };

    const [items, total] = await Promise.all([
      prisma.incident.findMany({
        where,
        orderBy: [{ severity: "asc" }, { lastSeenAt: "desc" }],
        take: q.data.take,
        skip: q.data.skip,
        include: { rca: true },
      }),
      prisma.incident.count({ where }),
    ]);
    return reply.send({ items, total, source: "db" });
  });

  app.get("/incidents/:id", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const incident = await prisma.incident.findUnique({
      where: { id },
      include: { rca: true, signalRefs: { orderBy: { receivedAt: "desc" }, take: 100 } },
    });
    if (!incident) return reply.code(404).send({ error: "not found" });
    return reply.send(incident);
  });

  app.get("/incidents/:id/signals", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const limitQ = (req.query as { limit?: string }).limit;
    const limit = Math.min(500, Math.max(1, Number(limitQ ?? 100)));
    const signals = await RawSignal.find({ incidentId: id })
      .sort({ receivedAt: -1 })
      .limit(limit)
      .lean();
    return reply.send({ items: signals });
  });

  // ── Workflow transitions (State pattern) ─────────────────────────
  app.post("/incidents/:id/transition", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const parsed = TransitionSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const current = await prisma.incident.findUnique({ where: { id } });
    if (!current) return reply.code(404).send({ error: "not found" });

    if (
      parsed.data.expectedVersion !== undefined &&
      parsed.data.expectedVersion !== current.version
    ) {
      return reply.code(409).send({
        error: "version mismatch — incident was modified by another request",
        currentVersion: current.version,
      });
    }

    let result;
    try {
      result = runTransition(current, parsed.data.to, parsed.data.rca);
    } catch (err) {
      if (err instanceof IllegalTransitionError)
        return reply.code(409).send({ error: err.message });
      if (err instanceof RcaRequiredError)
        return reply.code(422).send({ error: err.message });
      throw err;
    }

    try {
      const updated = await prisma.$transaction(async (tx) => {
        // Optimistic concurrency: updateMany supports a non-unique `where`, so we
        // can gate by version. count === 0 means another writer raced us.
        const updRes = await tx.incident.updateMany({
          where: { id, version: current.version },
          data: {
            state: result.state,
            resolvedAt: result.resolvedAt,
            closedAt: result.closedAt,
            mttrSeconds: result.mttrSeconds,
            version: { increment: 1 },
          },
        });
        if (updRes.count !== 1) throw new VersionConflict();

        const upd = await tx.incident.findUniqueOrThrow({ where: { id } });
        if (parsed.data.rca) {
          await tx.rCA.upsert({
            where: { incidentId: id },
            create: {
              incidentId: id,
              startTime: parsed.data.rca.startTime,
              endTime: parsed.data.rca.endTime,
              rootCauseCategory: parsed.data.rca.rootCauseCategory,
              fixApplied: parsed.data.rca.fixApplied,
              preventionSteps: parsed.data.rca.preventionSteps,
              authoredBy: parsed.data.rca.authoredBy ?? null,
            },
            update: {
              startTime: parsed.data.rca.startTime,
              endTime: parsed.data.rca.endTime,
              rootCauseCategory: parsed.data.rca.rootCauseCategory,
              fixApplied: parsed.data.rca.fixApplied,
              preventionSteps: parsed.data.rca.preventionSteps,
              authoredBy: parsed.data.rca.authoredBy ?? null,
            },
          });
        }
        return upd;
      });
      return reply.send(updated);
    } catch (err) {
      if (err instanceof VersionConflict) {
        return reply.code(409).send({
          error: "version mismatch — incident was modified by another request",
          currentVersion: current.version,
        });
      }
      throw err;
    }
  });

  // Save / preview RCA without changing state — supports the dashboard's "save draft" button.
  app.post("/incidents/:id/rca", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const parsed = RcaSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const v = RcaValidator.validate(parsed.data);
    if (!v.ok) return reply.code(422).send({ error: v.reason });

    const rca = await prisma.rCA.upsert({
      where: { incidentId: id },
      create: {
        incidentId: id,
        startTime: parsed.data.startTime,
        endTime: parsed.data.endTime,
        rootCauseCategory: parsed.data.rootCauseCategory,
        fixApplied: parsed.data.fixApplied,
        preventionSteps: parsed.data.preventionSteps,
        authoredBy: parsed.data.authoredBy ?? null,
      },
      update: {
        startTime: parsed.data.startTime,
        endTime: parsed.data.endTime,
        rootCauseCategory: parsed.data.rootCauseCategory,
        fixApplied: parsed.data.fixApplied,
        preventionSteps: parsed.data.preventionSteps,
        authoredBy: parsed.data.authoredBy ?? null,
      },
    });
    return reply.send(rca);
  });

  // ── Process metrics ──────────────────────────────────────────────
  app.get("/metrics", async () => ({
    ingestion: producer.stats,
    consumer: consumerStats,
    buffer: {
      size: producer.buffer.size,
      utilization: producer.buffer.utilization,
      dropped: producer.buffer.dropped,
      enqueued: producer.buffer.enqueued,
    },
  }));

  app.get("/metrics/throughput", async (req, _reply) => {
    const minutes = Math.max(1, Math.min(60, Number((req.query as { minutes?: string }).minutes ?? 15)));
    const since = new Date(Date.now() - minutes * 60_000);
    const rows = await prisma.signalMetric.findMany({
      where: { bucket: { gte: since } },
      orderBy: { bucket: "asc" },
    });
    return { items: rows };
  });
}

// Centralised error handler — never leak stack traces to clients.
export function attachErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply: FastifyReply) => {
    req.log.error({ err: err.message, stack: err.stack }, "request failed");
    if (err.statusCode && err.statusCode < 500)
      return reply.code(err.statusCode).send({ error: err.message });
    return reply.code(500).send({ error: "internal_error" });
  });
}
