# IMS — Mission-Critical Incident Management System

A production-grade Incident Management System for monitoring a complex distributed
stack (APIs, MCP Hosts, Caches, Queues, RDBMS, NoSQL). It ingests high-volume
failure signals, debounces & correlates them into Work Items, dispatches alerts via
severity-routed strategies, runs a strict state machine through to a mandatory RCA,
and exposes a live dashboard for SREs.

> Built as a take-home for the **Zeotap SRE internship**.

---

## TL;DR — one-command boot

```bash
docker compose up --build
```

Then:

| URL | Purpose |
|---|---|
| http://localhost:5173 | Dashboard (Live Feed + RCA form) |
| http://localhost:4000/health | Liveness |
| http://localhost:4000/ready | Readiness (checks PG + Mongo + Redis) |
| http://localhost:4000/metrics | JSON metrics |

In another terminal, watch the cascade simulation light up the dashboard:

```bash
node scripts/simulate-cascade.mjs           # ~30s scripted cascade
node scripts/simulate-cascade.mjs --burst   # also fire a 10k signal burst
```

To run the unit test suite:

```bash
cd backend && npm install && npm test
```

---

## Architecture

```
                                                                  WebSocket
                                                                 ┌─────────▶  Dashboard (React)
                                                                 │  /ws       Live Feed · RCA form
                                                                 │
       ┌───────────────────────┐                                 │
HTTP   │  Fastify API          │                  ┌───────────────────────────────┐
─────▶ │  · /signals (rate-lim)│  enqueue         │                               │
       │  · /signals/batch     │ ──────────────▶  │       Ring Buffer (50k)       │
       │  · CRUD /incidents    │                  │   drop-oldest backpressure    │
       │  · /metrics /health   │                  └─────────────┬─────────────────┘
       └───────────────────────┘                                │  flush every 50 ms
                                                                ▼
                                          ┌────────────────────────────────────┐
                                          │  Producer flush worker             │
                                          │  bulk insertMany → MongoDB         │
                                          │  + queue "ingest-batch" → BullMQ   │
                                          └─────────────────┬──────────────────┘
                                                            │
                                                            ▼
                                          ┌────────────────────────────────────┐
                                          │  BullMQ Worker (concurrency=8)     │
                                          │   1. Debouncer.observe()           │   (Redis sorted-set window)
                                          │   2. Postgres tx: create-or-link   │   (optimistic version locking)
                                          │   3. Mongo back-link signal→inc    │
                                          │   4. AlertRouter.dispatchAll()     │   (Strategy: PD/Slack/Email)
                                          │   5. SignalMetric (1-min bucket)   │   (TimescaleDB hypertable)
                                          │   6. refresh dashboard cache + pub │
                                          └────────────────────────────────────┘
                                                            │
                                                            ▼
                                          ┌────────────────────────────────────┐
                                          │  Redis pub/sub  →  WS fan-out      │
                                          └────────────────────────────────────┘
```

### Data store responsibilities

| Store | Role | Why |
|---|---|---|
| **MongoDB** | **Data Lake** — every raw signal payload, queryable | High-volume audit log; flexible payload schema; rich indexed lookup by `componentId`/`incidentId`/time |
| **PostgreSQL + TimescaleDB** | **Source of Truth** — Incidents, RCAs, time-series | ACID transactions for the State machine + version-column optimistic locking; Timescale hypertable for `SignalMetric` aggregations |
| **Redis** | **Hot-path Cache + Queue + Pub/Sub** | Dashboard snapshot under `ims:dashboard:state`; BullMQ stream for async jobs; debouncer's per-component sliding-window sorted set |

### Mermaid sequence — the critical path

```mermaid
sequenceDiagram
    autonumber
    participant Client
    participant API as Fastify API
    participant RB as RingBuffer
    participant FW as Flush Worker
    participant Mongo
    participant Q as BullMQ
    participant W as Worker
    participant Deb as Debouncer (Redis)
    participant PG as Postgres
    participant Alert as AlertRouter
    participant WS as WebSocket

    Client->>API: POST /signals
    API->>API: TokenBucket.tryConsume()
    alt rate limited
        API-->>Client: 429
    else
        API->>RB: push (drop-oldest if full)
        API-->>Client: 202 accepted
    end
    loop every 50ms
        FW->>RB: drain(1000)
        FW->>Mongo: insertMany (durable audit)
        FW->>Q: add ingest-batch
    end
    W->>Q: pop job
    loop per signal
        W->>Deb: observe(componentId, ts)
        alt active key exists → LINK
            W->>PG: tx: increment count + append SignalRef
        else no active key → CREATE
            W->>PG: tx: create Incident + SignalRef
            W->>Alert: dispatchAll(severity, type)
            W->>Deb: bindActive(componentId, incidentId)
        end
        W->>Mongo: back-link signal.incidentId
    end
    W->>WS: pub "incident:update"
    WS-->>Client: dashboard refresh
```

---

## Design patterns implemented (LLD)

### 1. **State pattern** — `backend/src/workflow/states.ts`

Each `IncidentState` is its own class encapsulating the transitions it allows.
`OPEN → INVESTIGATING → RESOLVED → CLOSED` is enforced; `CLOSED` is terminal.
The transition function is **pure** — it returns the new state shape, and the API
layer persists it inside a transaction. This makes the state machine trivially
unit-testable (see `backend/test/states.test.ts`).

> Bonus: `RESOLVED → CLOSED` recomputes **MTTR** automatically from `firstSeenAt`,
> and rejects the transition if `RcaValidator` returns `{ ok: false }`.

### 2. **Strategy pattern** — `backend/src/workflow/alertStrategy.ts`

`AlertRouter.route(ctx)` returns the list of `AlertStrategy` instances to fire,
chosen by `(severity, componentType)`. Adding a new channel is one new class +
one factory rule. Routing rules:

| Severity | Channels |
|---|---|
| **P0** | PagerDuty + Slack |
| **P1** | Slack + Email |
| **P2** on RDBMS/NoSQL | Slack |
| **P2** elsewhere | Email |
| **P3** | Silent (recorded, no notification) |

### 3. **Producer / Consumer + Backpressure** — `backend/src/ingest/`

The Producer side decouples the API from the persistence layer with a 50k-slot
**ring buffer** (drop-oldest policy) flushed every 50 ms. This means the system
**never crashes when the persistence layer is slow** — it sheds load gracefully
and exposes `dropped` + `flushFailures` counters.

### 4. **Optimistic concurrency** — Postgres `version` column

Every `Incident` row carries a `version` int that the State-pattern transition
endpoint requires the client to match (`expectedVersion`). The `update where
version = X` clause means concurrent close attempts deterministically fail one
side with HTTP 409 instead of corrupting state.

---

## Key requirements & where each is satisfied

| Requirement | Where it lives |
|---|---|
| 10k signals/sec burst tolerance | `ingest/ringBuffer.ts` (drop-oldest) + `ingest/producer.ts` (50ms batched flush) |
| Debounce 100 signals / 10 s = 1 work item, all linked | `workflow/debouncer.ts` (Redis ZSET window + active-key TTL) + `workflow/consumer.ts` |
| Async processing | BullMQ worker `workflow/consumer.ts` |
| Mandatory RCA on CLOSE | `workflow/rcaValidator.ts` invoked from `workflow/states.ts` |
| MTTR auto-calculation | `workflow/states.ts` ResolvedState → CLOSED |
| Strategy pattern alerts | `workflow/alertStrategy.ts` |
| State pattern lifecycle | `workflow/states.ts` |
| Rate limiter | global `TokenBucket` + per-IP `@fastify/rate-limit` |
| `/health` endpoint | `api/routes.ts` |
| Throughput metrics every 5 s | `observability/ticker.ts` |
| Retry logic for DB writes | `util/retry.ts` (exponential backoff + full jitter) |
| Unit tests for RCA validation | `test/rcaValidator.test.ts` (+ states, ringBuffer, retry, alertStrategy) |
| Time-series aggregations | `SignalMetric` (Timescale hypertable) + `GET /metrics/throughput` |
| Hot-path dashboard cache | Redis `ims:dashboard:state` |
| Live feed UI sorted by severity | `frontend/src/components/LiveFeed.tsx` |
| Incident detail w/ raw signals | `frontend/src/components/IncidentDetail.tsx` + `SignalList.tsx` |
| RCA form (date/time, dropdown, text areas) | `frontend/src/components/RcaForm.tsx` |

---

## Backpressure — how we handle it

Backpressure is the **single hardest property** of an ingest system. The IMS
layers four mechanisms to ensure the API stays up even when persistence is sick:

1. **Per-IP rate limit (`@fastify/rate-limit`)** — caps a single bad actor at 5k
   req/s/IP. Returns `429` with no DB I/O.

2. **Global token-bucket on the producer** — protects the in-process ring buffer
   from genuinely pathological aggregate traffic. Configurable via
   `INGEST_RATE_LIMIT_RPS` (default 12,000/s).

3. **Bounded ring buffer (drop-oldest)** — `INGEST_BUFFER_MAX` (default 50,000).
   When full, the oldest entry is overwritten and `dropped` increments. We
   prefer dropping ancient signals over crashing — and the dashboard's
   `dropped` counter is visible so SREs can see backpressure happening in
   real time.

4. **Async flush + retry-on-write** — the flush worker drains in 1000-sized
   batches every 50 ms, calling `withRetry()` (exp-backoff + full jitter) on
   both the Mongo `insertMany` and the BullMQ `queue.add`. Persistence
   slowness translates to longer drain latency, not request failures.

5. **Optimistic locking on incident state** — concurrent transitions race-fail
   with 409 instead of clobbering state.

The `ThroughputBar` component on the dashboard surfaces all of these counters
(buffer fill %, drops, 429s, flush failures) so an operator can *see*
backpressure as it occurs.

---

## Security posture

* All inbound payloads are validated with **zod schemas** at the route boundary
  (length-bounded strings, severity & state enums, max batch size 1000).
* No `eval`, no dynamic SQL — everything goes through Prisma's parameterised
  queries.
* nginx adds `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: strict-origin-when-cross-origin`, and a tight
  `Permissions-Policy`.
* Errors funneled through one handler (`attachErrorHandler`) — no stack traces
  ever leak to clients.
* CORS origin is configurable (default `*` for the demo; tighten in prod).
* `trustProxy: true` is set so X-Forwarded-For drives rate limits when behind
  a reverse proxy.
* `body-limit` is set to 4 MB on the API to bound memory per request.
* The Dockerfiles install only production deps in the runtime stage.

---

## Project layout

```
.
├─ backend/
│  ├─ src/
│  │  ├─ api/                  REST + WebSocket
│  │  ├─ db/                   Prisma, Mongoose, Redis clients
│  │  ├─ ingest/               Producer, ring buffer, token bucket
│  │  ├─ workflow/             State, Strategy, Debouncer, Consumer, RCA validator
│  │  ├─ observability/        Throughput ticker
│  │  ├─ util/                 retry helper
│  │  ├─ config.ts             zod-validated env config
│  │  ├─ logger.ts             pino logger
│  │  ├─ types.ts              wire schemas
│  │  └─ index.ts              entry point
│  ├─ prisma/schema.prisma     PG schema (TimescaleDB-aware)
│  ├─ test/                    Vitest unit tests
│  ├─ Dockerfile
│  └─ package.json
├─ frontend/
│  ├─ src/
│  │  ├─ api/client.ts         REST + WebSocket client
│  │  ├─ components/           LiveFeed · IncidentDetail · RcaForm · TransitionBar · ThroughputBar · SignalList · Header
│  │  ├─ App.tsx               shell
│  │  ├─ main.tsx              bootstrap
│  │  └─ index.css             Tailwind base + custom
│  ├─ Dockerfile               nginx-based
│  ├─ nginx.conf
│  └─ package.json
├─ scripts/
│  ├─ simulate-cascade.mjs     scripted multi-stage failure
│  └─ sample-failures.json     static fixture
├─ docs/
│  ├─ ARCHITECTURE.md          deeper system design
│  ├─ DESIGN-PATTERNS.md       LLD walkthrough
│  ├─ BACKPRESSURE.md          full backpressure essay
│  ├─ TECH-STACK.md            why each tech was chosen
│  └─ prompts/                 the prompts/spec used to drive this build
├─ docker-compose.yml
└─ README.md
```

---

## Tech stack — choices & rationale

* **Node.js 20 + TypeScript + Fastify** — Fastify is among the fastest Node HTTP
  servers (~70k req/s on a modern box) with first-class plugin ergonomics
  (`@fastify/rate-limit`, `@fastify/websocket`). TS gives us strict types for
  state-machine correctness.
* **BullMQ + Redis Streams** — battle-tested job queue with built-in retry,
  backoff, and worker concurrency primitives. No need to hand-roll a queue.
* **Prisma + PostgreSQL + TimescaleDB** — Prisma's `$transaction` makes
  state-machine writes atomic; the same DB handles relational *and* time-series
  via Timescale's hypertable extension. One operational surface, two
  superpowers.
* **MongoDB** — perfect fit for the data lake: schemaless `payload` field,
  fast bulk writes, indexed queries by `incidentId` for drill-down.
* **React 18 + Vite + Tailwind** — instant HMR for dev iteration, tiny prod
  build (~80kb gzipped), Tailwind keeps the styling tight without a CSS file
  explosion.
* **Vitest** — fast, ESM-native, drop-in `vi.fn()` mocking.

> See `docs/TECH-STACK.md` for the long-form version with alternatives I
> considered and why each was rejected.

---

## Running the test suite

```bash
cd backend
npm install
npm test
```

The suite covers:

- `RcaValidator` — every required-field / range-check branch
- State pattern — every legal & illegal transition + MTTR math
- `RingBuffer` — FIFO + drop-oldest semantics
- `TokenBucket` — capacity + refill behavior
- `withRetry` — success-on-first, retry-until-success, exhaustion, abort
- `AlertRouter` — every severity/component routing rule

These are pure unit tests with **no infrastructure dependencies**, so they run
in <1 s.

---

## Submission checklist

- [x] `/backend` and `/frontend` in a single repo
- [x] Docker Compose for one-command setup
- [x] Architecture diagram (ASCII + Mermaid sequence)
- [x] Backpressure section
- [x] Sample failure data + simulation script
- [x] Prompts/spec/plans checked into `docs/prompts/`
- [x] Unit tests with assertions on RCA validation
- [x] DB write retry logic (`withRetry` used at every persistence call site)
- [x] `/health` endpoint
- [x] Console throughput metrics every 5 s
- [x] State + Strategy patterns
- [x] Mandatory RCA on CLOSE
- [x] Auto MTTR calculation
- [x] Live feed sorted by severity
- [x] Drill-down to raw signals
- [x] RCA form (datetime pickers, dropdown, text areas)
- [x] Rate limiter (global token bucket + per-IP)

---

## Bonus / creative additions

* **Live throughput bar** — the dashboard surfaces ingest rate, process rate,
  buffer fill %, drops, 429s, and flush failures in real time. SREs can
  literally **watch backpressure** as a request storm hits.
* **Optimistic concurrency on Incident state** — prevents two operators from
  silently overwriting each others' transitions.
* **Severity escalation** — if a P2 signal joins an existing P1 incident,
  the incident auto-upgrades to whichever severity is highest. Real-world
  cascades start small and get worse; the IMS reflects that.
* **Mongo→Postgres back-link** — the raw signal in Mongo is updated with
  `incidentId` after correlation, so the data lake is *queryable both ways*.
* **TimescaleDB hypertable promotion at boot** — idempotent, no manual
  migration step. If the extension is missing it gracefully degrades to
  vanilla Postgres.

— Built with care for the Zeotap SRE internship.
