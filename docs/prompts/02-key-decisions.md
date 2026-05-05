# Key design decisions & their reasoning

A flat list of "I chose X because Y" so a reviewer can challenge any one
without having to reverse-engineer the whole thing.

## D1 — Drop-oldest ring buffer over unbounded queue

**Decision:** When the in-memory buffer is full, overwrite the oldest entry.
**Why:** An unbounded queue is a memory leak waiting to happen and *will*
crash the process. A bounded buffer with drop-oldest preserves freshness, never
allocates unboundedly, and exposes a `dropped` counter operators can see.
**Trade-off:** Ancient signals can be lost. We accept this — it's the right
trade-off for "system must not crash."

## D2 — Two consumers from the buffer

**Decision:** Flush worker writes to *both* MongoDB and BullMQ.
**Why:** The audit lake (Mongo) is a different reliability domain from the
workflow engine (PG). Decoupling means a slow PG never blocks the lake (and
vice versa), and we don't have to retrofit a teed pipeline later.

## D3 — Redis for debounce, not Postgres

**Decision:** Sliding-window debouncer is implemented in Redis (ZSET + active
key TTL).
**Why:** The debounce decision is on the *hot path* of every signal. A PG
roundtrip per signal would hard-cap us at PG's tps. Redis ZSET ops are
sub-millisecond and atomic via MULTI.

## D4 — Optimistic locking, not pessimistic

**Decision:** `Incident.version` int + `update where version = X`.
**Why:** Pessimistic `SELECT FOR UPDATE` would serialise concurrent operators
and reduce throughput. Optimistic locking is conflict-resolved at the API
edge with a clean 409 — much better UX and much higher throughput.

## D5 — TimescaleDB extension over a separate TSDB

**Decision:** Time-series via Postgres + TimescaleDB hypertable.
**Why:** One DB, one connection pool, one backup story, one auth model.
TimescaleDB's continuous aggregates + retention policies cover everything a
secondary TSDB would offer for our use case. See `docs/TECH-STACK.md`.

## D6 — `CLOSED` is terminal

**Decision:** No transition out of CLOSED.
**Why:** MTTR is computed at close time. Allowing reopen would mean either
recomputing MTTR (lying about the original duration) or retaining the original
MTTR (creating a confusing "closed but not closed" state). Forcing operators
to open a new incident is honest.

## D7 — Severity escalation on link

**Decision:** When a higher-severity signal links to an existing incident, the
incident's severity is upgraded to the worst seen.
**Why:** Real cascades start small and get worse. P0 "cluster down" signals
that arrive 4s after a P2 "elevated latency" signal are part of the same
incident — the P0 should drive the alert routing.

## D8 — Per-component bucketing inside a single job

**Decision:** Worker processes signals from different components in parallel,
but signals from the same component sequentially.
**Why:** Different components have independent debounce decisions. Same-
component signals must be ordered to avoid create-vs-link races.

## D9 — RCA validator is a static method, not an instance

**Decision:** `RcaValidator.validate(rca)` is pure & static.
**Why:** No state. No DI needs. Trivially testable. Used identically from the
state machine and the API "save draft" endpoint, so de-duping it as a static
class is the cleanest shape.

## D10 — Server-side RCA re-validation on transition

**Decision:** Even if the client just saved an RCA, the server re-validates
on every CLOSE.
**Why:** Defence in depth. The client can be wrong, malicious, or stale.
The state machine is the authoritative gate.
