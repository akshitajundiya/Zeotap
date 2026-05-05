// The Producer side of the pipeline.
//
//   HTTP/WS  →  TokenBucket  →  RingBuffer  →  flushWorker (batched)
//                                  │
//                                  └→  BullMQ "signals" queue (Redis)  →  consumer worker
//
// The async flushWorker drains the buffer at fixed intervals and writes both:
//   (a) the batch into the Mongo data lake (audit/durability)
//   (b) a "batch envelope" job into BullMQ for the workflow engine to debounce & correlate
//
// This decoupling is what allows the API layer to absorb 10k+/sec spikes without
// the persistence layer becoming the bottleneck.

import { Queue } from "bullmq";
import { config } from "../config.js";
import { redisQueue } from "../db/redis.js";
import { RawSignal } from "../db/mongo.js";
import { logger } from "../logger.js";
import { withRetry } from "../util/retry.js";
import type { Signal } from "../types.js";
import { RingBuffer } from "./ringBuffer.js";
import { TokenBucket } from "./rateLimiter.js";

export const SIGNAL_QUEUE = "ims.signals";

export const signalQueue = new Queue(SIGNAL_QUEUE, {
  connection: redisQueue,
  defaultJobOptions: {
    removeOnComplete: { age: 3600, count: 50_000 },
    removeOnFail: { age: 24 * 3600 },
    attempts: 5,
    backoff: { type: "exponential", delay: 200 },
  },
});

interface IngestStats {
  acceptedTotal: number;
  rateLimitedTotal: number;
  droppedBufferTotal: number;
  flushedTotal: number;
  flushFailures: number;
  lastFlushBatch: number;
}

export class Producer {
  readonly buffer = new RingBuffer<Signal & { receivedAt: number; sourceIp?: string }>(
    config.INGEST_BUFFER_MAX,
  );
  private readonly limiter = new TokenBucket(
    config.INGEST_RATE_LIMIT_RPS,
    config.INGEST_RATE_LIMIT_RPS,
  );
  private flushHandle: NodeJS.Timeout | null = null;
  private readonly flushIntervalMs = 50;     // 20 flushes/sec
  private readonly flushBatchMax = 1000;     // 20 * 1000 = 20k/sec drain ceiling

  readonly stats: IngestStats = {
    acceptedTotal: 0,
    rateLimitedTotal: 0,
    droppedBufferTotal: 0,
    flushedTotal: 0,
    flushFailures: 0,
    lastFlushBatch: 0,
  };

  /** Returns false on rate-limit (429), true on accepted. Drops counted separately. */
  enqueue(signal: Signal, sourceIp?: string): boolean {
    if (!this.limiter.tryConsume(1)) {
      this.stats.rateLimitedTotal++;
      return false;
    }
    const wrapped = { ...signal, receivedAt: Date.now(), sourceIp };
    const fit = this.buffer.push(wrapped);
    if (!fit) this.stats.droppedBufferTotal++;
    this.stats.acceptedTotal++;
    return true;
  }

  start(): void {
    if (this.flushHandle) return;
    this.flushHandle = setInterval(() => void this.flushOnce(), this.flushIntervalMs);
    logger.info({ flushIntervalMs: this.flushIntervalMs }, "producer flusher started");
  }

  async stop(): Promise<void> {
    if (this.flushHandle) clearInterval(this.flushHandle);
    this.flushHandle = null;
    await this.flushOnce(); // drain remaining
    await signalQueue.close();
  }

  private async flushOnce(): Promise<void> {
    const batch = this.buffer.drain(this.flushBatchMax);
    if (batch.length === 0) return;
    this.stats.lastFlushBatch = batch.length;

    try {
      // (a) durable write to Mongo data lake — bulk insertMany for throughput.
      const docs = await withRetry(
        () =>
          RawSignal.insertMany(
            batch.map((s) => ({
              componentId: s.componentId,
              componentType: s.componentType,
              severity: s.severity,
              message: s.message,
              payload: s.payload ?? {},
              receivedAt: new Date(s.receivedAt),
              sourceIp: s.sourceIp ?? null,
            })),
            { ordered: false, lean: true },
          ),
        {
          attempts: 3,
          baseMs: 100,
          onRetry: (err, attempt) =>
            logger.warn({ attempt, err: (err as Error).message }, "mongo insertMany retry"),
        },
      );

      // (b) hand off correlation IDs to the workflow engine.
      await withRetry(
        () =>
          signalQueue.add(
            "ingest-batch",
            {
              refs: docs.map((d, i) => ({
                mongoId: String(d._id),
                componentId: batch[i]!.componentId,
                componentType: batch[i]!.componentType,
                severity: batch[i]!.severity,
                receivedAt: batch[i]!.receivedAt,
                message: batch[i]!.message,
              })),
            },
            { jobId: undefined },
          ),
        { attempts: 5, baseMs: 50 },
      );

      this.stats.flushedTotal += batch.length;
    } catch (err) {
      this.stats.flushFailures++;
      logger.error(
        { err: (err as Error).message, batchSize: batch.length },
        "flush failed — batch lost after retries",
      );
      // We deliberately *do not* re-enqueue here: the signals already drained from
      // the ring buffer. In a real-world deployment this would land on a DLQ/disk
      // spool. The audit lake (Mongo) is our durable record once a batch succeeds.
    }
  }
}

export const producer = new Producer();
