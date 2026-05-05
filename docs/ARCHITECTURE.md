# IMS Architecture — Deep Dive

## Goals

1. Sustain **10,000 signals/sec** bursts without the API ever crashing.
2. Correlate noisy, high-volume signals into a small number of **Work Items**.
3. Drive each Work Item to a **CLOSED** state with a mandatory **RCA**.
4. Stay legible in the dashboard: live feed, drill-down, RCA editor.
5. Be **operable**: surface backpressure, dropped messages, flush failures.

## High-level dataflow

```
client ── HTTP(S) ──▶ Fastify (validation + per-IP rate limit)
                       │
                       ▼
                token-bucket (global rate ceiling)
                       │
                       ▼
                ring buffer (50k, drop-oldest)
                       │
                       ▼
            flush worker (every 50 ms, batches of 1000)
                  ┌────┴────┐
                  ▼         ▼
              MongoDB    BullMQ (Redis Streams)
              (audit)         │
                              ▼
                        worker (concurrency=8)
                              │
                              ▼
                  Debouncer ─ Postgres tx ─ AlertRouter
                              │
                              ▼
                    pub/sub → WebSocket fan-out
```

## Why two DBs?

Because they answer fundamentally different queries:

| Query | Best-fit store |
|---|---|
| “What were the last 100 raw signals for incident X?” | MongoDB (single index lookup, paged read) |
| “Has the active incident for `CACHE_CLUSTER_01` resolved yet?” | Postgres (FK + state column) |
| “Sum signals/min for the last 6 hours, grouped by component” | TimescaleDB (continuous aggregate territory) |
| “Top 50 active incidents sorted by severity for the dashboard” | Redis (cached snapshot, 30s TTL) |

Trying to force one store to do all of these makes the dashboard slow and the
analytics expensive. The split is the *whole* point.

## State machine

```
            ┌──────────────────────────────┐
            ▼                              │
         ┌──────┐    investigate    ┌─────────────┐    fix    ┌──────────┐    close (RCA)    ┌────────┐
START ─▶ │ OPEN │ ─────────────────▶│INVESTIGATING│ ────────▶ │ RESOLVED │ ────────────────▶ │ CLOSED │
         └──────┘                   └─────────────┘           └──────────┘                   └────────┘
            ▲       reopen                                         │
            └─────────────────────────────────────────────────────┘
                  (CLOSED is terminal — no transitions out)
```

* `RESOLVED → CLOSED` invokes `RcaValidator.validate(rca)` — fails the request
  with HTTP 422 and a descriptive reason if any field is missing or malformed.
* `RESOLVED → CLOSED` computes `MTTR = closedAt - firstSeenAt` and stores it on
  the incident row.
* `CLOSED` is **terminal** to preserve MTTR audit integrity. If the same
  component fails again, a fresh incident is created.

## Debouncing

Per-component sliding window, implemented with two Redis keys:

```
ims:dbnc:win:<componentId>     ZSET, members are signal timestamps, score = ts
ims:dbnc:active:<componentId>  STRING, value = active incidentId, TTL = 10s
```

For each incoming signal:

1. `ZREMRANGEBYSCORE` trims entries older than `now - 10s`.
2. `ZADD` new timestamp.
3. `EXPIRE` the window key to 20s (avoid leaks).
4. `ZCARD` returns the in-window count.
5. `GET` of the active key tells us whether to create-or-link.

This is **lock-free** because `MULTI` is atomic, and per-component **race-free**
because the worker buckets the batch by componentId and processes each bucket
sequentially. Different components run in parallel.

## Concurrency model

* **Producer side:** the Fastify event loop accepts requests as fast as it can
  parse JSON. Each accepted signal is a single `RingBuffer.push` (O(1)) — no
  syscalls, no locks.
* **Flush worker:** a single timer-driven loop drains up to 1k signals per tick,
  20 ticks/sec → drain ceiling of 20k/s, well above the 10k/s requirement.
* **Consumer side:** BullMQ worker with `concurrency: 8`. Per-job batching and
  per-component bucketing keep create/link decisions race-free.
* **Postgres optimistic locking:** `Incident.version` column. Update statements
  use `where: { id, version: current.version }` so concurrent writes
  deterministically lose with a Prisma `RecordNotFound` and the API returns 409.

## Failure modes & responses

| Failure | Response |
|---|---|
| Mongo slow / down | Retries with full-jitter backoff. After 3 attempts, batch is dropped and `flushFailures` increments. The audit log is best-effort. |
| Postgres slow / down | Worker job fails, BullMQ retries up to 5 times with exp backoff. After exhaustion the job lands in the DLQ (`removeOnFail: { age: 24h }`). |
| Redis down | Whole system degrades — both BullMQ and the debouncer depend on it. Liveness (`/ready`) reports false; the load balancer should remove the pod. |
| Burst > 10k/s | Producer-side token bucket returns 429s. Ring buffer absorbs micro-spikes; drops increment for sustained overload. |
| Operator races | Optimistic version locking → 409 to one side. |
| Bad RCA on close | RcaValidator → 422 with reason. |

## Throughput budget (back-of-envelope)

* Single Fastify instance benchmarks at ~70k req/s on a modern laptop.
* JSON parsing of a typical 200-byte signal: ~5 µs.
* `RingBuffer.push`: ~50 ns.
* Flush worker drain → `insertMany(1000)` to Mongo: ~50 ms wall on local.
* BullMQ `add` is sub-ms.

So one backend instance comfortably handles 10k/s sustained, and the
**bottleneck moves to Mongo** under sustained higher load — at which point
`flushFailures` would start ticking up and the operator would scale the lake
horizontally (Mongo replica set or sharded cluster).

## Why TimescaleDB for the time-series, not InfluxDB?

* Same Postgres connection — one client, one credential, one pool.
* The `SignalMetric` rows participate in normal Prisma transactions.
* TimescaleDB's continuous aggregates would be a one-line addition once
  retention rules are needed (`SELECT add_continuous_aggregate_policy(...)`).
* InfluxDB would force a second SDK + auth model + ops surface.
