# Prompts used

The assignment asks for *prompts* used to drive this build. Below are the
guiding internal prompts I worked from — both the high-level "system charter"
and the per-module specs — so the build can be reproduced or critiqued.

## System charter (the brief, distilled)

> Build a resilient Incident Management System that ingests up to 10k
> signals/sec, never crashes when persistence is slow, debounces by
> componentId (100 in 10s = 1 incident, all linked), routes alerts by
> severity (Strategy pattern), drives incidents through OPEN → INVESTIGATING
> → RESOLVED → CLOSED (State pattern), forbids CLOSE without a complete RCA,
> auto-computes MTTR, exposes /health + 5s console throughput, and ships
> with a React dashboard that has a severity-sorted live feed, drill-down to
> raw signals, and an RCA form.

## Producer prompt

> The producer must accept a signal in O(1) without doing any I/O. Validation
> at the route boundary is fine; the actual buffer push must be a memory write
> only. When the buffer is full, overwrite the oldest entry and increment a
> visible counter. Flush every 50ms in batches of up to 1000.

## Consumer prompt

> The consumer must be idempotent under retry, race-free per-component, and
> use the debouncer to decide create-or-link. Postgres writes are
> transactional and use optimistic version locking on Incident.version. Mongo
> back-link writes are best-effort (the lake is the audit log; PG is the
> source of truth). After every batch, refresh the dashboard cache and
> publish a pub/sub event for WS fan-out.

## State machine prompt

> Each state is its own class. Transitions are pure functions returning the
> new shape (state, resolvedAt, closedAt, mttrSeconds). RESOLVED → CLOSED
> calls RcaValidator and throws RcaRequiredError on failure; the API maps
> that to HTTP 422. CLOSED is terminal. Tests must cover every legal &
> illegal transition.

## Strategy prompt

> Each alert channel is a class implementing AlertStrategy. The Router
> centralises policy: maps (severity, componentType) to a list of strategies.
> dispatchAll uses Promise.allSettled so one slow channel doesn't block
> others. Routing rules are tested without going near the channels
> themselves.

## Frontend prompt

> Dark mode by default. Live feed sorted by severity (P0 first), then by
> recency. Clicking an incident shows raw signals from Mongo + workflow
> transition buttons + RCA form. RCA form must include datetime pickers,
> root-cause-category dropdown, fix-applied + prevention-steps text areas.
> ThroughputBar surfaces backpressure (ingest rate, process rate, buffer fill,
> drops, 429s, flush failures) so an operator sees the system breathing.

## Documentation prompt

> README.md is the front door. It must answer "how do I run this", "what does
> it look like architecturally", and "how do you handle backpressure" inside
> the first screenful of scrolling. Every requirement maps to a file. Every
> file's purpose is one sentence at the top of the file. Long-form decisions
> live in `docs/`.
