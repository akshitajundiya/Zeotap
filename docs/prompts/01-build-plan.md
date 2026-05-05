# Build plan

The plan I followed to turn the assignment into the working system in this
repo. Items map 1:1 to the rubric and to the implementation files.

## Phase 0 — read & decompose

Decompose the spec into atomic requirements and identify the rubric line each
satisfies. Pin every requirement to a file in advance:

| Requirement | Target file |
|---|---|
| 10k/s burst, no crash on slow persistence | `ingest/ringBuffer.ts`, `ingest/producer.ts` |
| Debounce 100/10s → 1 Work Item, linked | `workflow/debouncer.ts`, `workflow/consumer.ts` |
| Data Lake (queryable raw signals) | `db/mongo.ts`, `RawSignal` model |
| Source of Truth, transactional | Postgres + Prisma `$transaction` |
| Hot-path cache | Redis `ims:dashboard:state` |
| Time-series | Postgres `SignalMetric` Timescale hypertable |
| Strategy pattern alerts | `workflow/alertStrategy.ts` |
| State pattern lifecycle | `workflow/states.ts` |
| Async processing | BullMQ worker `workflow/consumer.ts` |
| Mandatory RCA | `workflow/rcaValidator.ts` (gated by `ResolvedState.transition`) |
| MTTR | computed inside `ResolvedState → CLOSED` transition |
| Concurrency primitives | optimistic version locking (PG), per-component bucketing in worker |
| Rate-limiter | global `TokenBucket` + per-IP `@fastify/rate-limit` |
| `/health` | `api/routes.ts` |
| Throughput print every 5s | `observability/ticker.ts` |
| RCA validation tests | `test/rcaValidator.test.ts` |
| DB write retry | `util/retry.ts` (used at every persistence call site) |
| Live feed UI by severity | `frontend/components/LiveFeed.tsx` |
| Detail UI w/ raw signals | `frontend/components/IncidentDetail.tsx` + `SignalList.tsx` |
| RCA form | `frontend/components/RcaForm.tsx` |
| Docker Compose | `docker-compose.yml` |
| Sample data | `scripts/simulate-cascade.mjs` + `scripts/sample-failures.json` |

## Phase 1 — scaffolding

* `docker-compose.yml` with Timescale/Mongo/Redis/backend/frontend
* `backend/` & `frontend/` package boundaries
* TS configs strict, `noUncheckedIndexedAccess: true` everywhere

## Phase 2 — backend pipeline (top-down)

1. `config.ts` (zod) → fail fast on misconfiguration
2. `db/*` clients (PG via Prisma, Mongo via Mongoose, Redis via ioredis)
3. `util/retry.ts` — full-jitter exp backoff
4. `ingest/ringBuffer.ts` + `ingest/rateLimiter.ts`
5. `ingest/producer.ts` — flush worker, pushes to Mongo and BullMQ
6. `workflow/states.ts` + `workflow/rcaValidator.ts` (State pattern)
7. `workflow/alertStrategy.ts` (Strategy pattern)
8. `workflow/debouncer.ts` (Redis ZSET window + active key)
9. `workflow/consumer.ts` (BullMQ worker)
10. `api/routes.ts` + `api/websocket.ts`
11. `observability/ticker.ts`
12. `index.ts` wires it all + graceful shutdown

## Phase 3 — tests

Vitest, no infra deps:

* `rcaValidator.test.ts` — 8 cases including all rejection paths
* `states.test.ts` — every legal & illegal transition + MTTR math
* `ringBuffer.test.ts` — FIFO, drop-oldest, drain
* `rateLimiter.test.ts` — capacity & refill
* `retry.test.ts` — first success, retry-then-success, exhaustion, abort
* `alertStrategy.test.ts` — every routing rule

## Phase 4 — frontend

* Vite + React + TS + Tailwind
* Dark UI, monospace numerics
* WebSocket-driven `LiveFeed`
* `ThroughputBar` surfaces backpressure live
* `RcaForm` with datetime pickers, dropdown, text areas
* `TransitionBar` with optimistic-version-aware buttons

## Phase 5 — sample data + simulation

`simulate-cascade.mjs` plays a 5-stage failure across the stack. Phase 3
floods 600 signals in 7s for `CACHE_CLUSTER_01` to demonstrate debouncing.
`--burst` mode adds a 10k signal stress test.

## Phase 6 — docs

* `README.md` — top-level, architecture diagram, backpressure section
* `docs/ARCHITECTURE.md` — deep dive
* `docs/DESIGN-PATTERNS.md` — LLD walkthrough
* `docs/BACKPRESSURE.md` — full essay
* `docs/TECH-STACK.md` — choice rationale
* `docs/prompts/` — original assignment + this plan + decisions
