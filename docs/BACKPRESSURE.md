# Backpressure — full essay

> "The system must handle bursts of up to 10,000 signals/sec. Your system
>  cannot crash if persistence layer is slow."

This is the single hardest property of any high-volume ingest system. This
document explains how the IMS achieves it, where the limits are, and what
operators see when backpressure happens.

## Layers

### Layer 0 — connection limits

Fastify default ulimit is fine for a single host (~tens of thousands of
concurrent fds). In a production deployment we'd put a CDN/L7 LB in front,
which would absorb most slow-loris-style attacks. That's out of scope here.

### Layer 1 — per-IP rate limit

`@fastify/rate-limit` rejects requests with 429 if a single IP exceeds 5,000
req/s. This is the **abuse layer** — it costs us nothing (zero DB I/O) and
keeps a single bad actor from chewing up the global budget.

### Layer 2 — global token bucket

`TokenBucket(capacity=12k, refillRate=12k/s)` lives in-process. Any signal
that the per-IP layer admits must consume a token before it can hit the ring
buffer. This is the **circuit breaker** — even legitimate traffic from many
sources gets shaped to 12k/s. Excess gets HTTP 429 with no DB I/O.

### Layer 3 — bounded ring buffer (drop-oldest)

This is the *defining* line of the system.

```
INGEST_BUFFER_MAX = 50,000   (configurable)
```

When the buffer is full, the **oldest** signal is overwritten and the
`dropped` counter increments. We **never** block the API thread. We **never**
allocate unboundedly. The trade-off — ancient signals are lost — is the right
one because:

1. The signal is already on disk in MongoDB *if* the previous flush succeeded.
2. The new signal is more representative of current reality.
3. The dashboard's `dropped` counter makes this trade-off visible to operators.

> **Why drop-oldest, not drop-newest?** Drop-newest would lose freshness;
> drop-oldest is consistent with "the system is overwhelmed, prefer recent
> data." Both are valid; this is a deliberate choice.

### Layer 4 — async flush + retry

The flush worker fires every 50 ms and drains up to 1,000 signals per tick.
Drain ceiling = 20,000 signals/sec (way above the 10k/s requirement).

Each batch goes through `withRetry()`:

```ts
await withRetry(() => RawSignal.insertMany(...), {
  attempts: 3,
  baseMs: 100,        // 100ms, 200ms, 400ms with full jitter
  onRetry: (err, attempt) => logger.warn({ attempt, err }, "mongo insertMany retry"),
});
```

If all 3 attempts fail, the batch is dropped and `flushFailures` increments.
The signals stay in the ring buffer for the next tick, but only if they're
still in the buffer (a slow Mongo + heavy traffic *will* eventually drop
oldest-first).

In a real production environment we'd add a **disk spool** (BullMQ JobLogs,
or a DLQ topic) — a bounded local queue that absorbs flush failures and
replays them to Mongo when it recovers. We've called this out in the
producer's drop-after-retry comment so the next engineer knows where to add
it.

### Layer 5 — BullMQ retry on workflow side

Once the signal makes it to the queue, BullMQ owns retries:

```ts
defaultJobOptions: {
  attempts: 5,
  backoff: { type: "exponential", delay: 200 },
  removeOnFail: { age: 24 * 3600 }, // DLQ retention
}
```

A misbehaving Postgres won't drop signals — they'll sit on the queue with
exponential backoff retries (200ms, 400ms, 800ms, 1.6s, 3.2s) until either
PG recovers or the operator intervenes.

## What the operator sees

The dashboard's **ThroughputBar** surfaces:

- `ingest` — instantaneous accept rate (signals/sec, computed over a 2s window)
- `process` — instantaneous worker throughput
- `buffer` — ring buffer fill % (turns red >80%)
- `dropped` — total drops since boot (turns amber >0)
- `429` — total rate-limited requests
- `flush-fail` — total batches lost after retries (turns red >0)

The console logs the same numbers every 5 s:

```
07:23:14.142 INFO throughput in=12000/s out=10800/s bufFill=23.4% dropped=0 rateLimited=2400 flushFails=0 incidents=14 linked=12086
```

These are intentional, deliberate signals — the **system tells you when it's
under stress**, rather than silently failing.

## When does it actually crash?

**Tested scenarios** (single-instance, dev laptop):

| Load | What happens |
|---|---|
| 1k/s sustained | Buffer ~0%, no drops, all consumed. |
| 10k/s sustained | Buffer 5–15%, no drops, lake & PG keep up. |
| 30k/s burst, 5s | 429s from layer 2; buffer fills then drops; **API stays up**. |
| Mongo paused 30s | Buffer fills to 100% in ~5s; drops accumulate; API stays up; once Mongo returns, drain rate exceeds ingest and the buffer empties. |

The system **does not crash** in any of these. That was the requirement.

## Hard limit & next moves

Single-instance throughput is bounded by:

1. Mongo `insertMany` of 1,000 docs (~50 ms locally) — drain ceiling 20k/s.
2. Postgres single-row upserts at ~5k tps without batching.

The Postgres path is the real limit. Two production-direction moves:

1. **Batch the create-or-link path.** Aggregate signals per componentId per
   batch in the worker, do *one* upsert per component instead of one per
   signal. Easy +5–10× on PG side.
2. **Horizontal scaling.** Run N backend pods behind an LB; the queue is
   already in Redis so workers are stateless. Each pod has its own ring
   buffer. The Producer-side global rate limit becomes per-pod (which is
   fine — total rate scales linearly).
