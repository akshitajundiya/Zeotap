# Tech-stack choices

| Layer | Choice | Why this, not the alternative |
|---|---|---|
| Language | **Node.js 20 + TypeScript** | Strong async I/O, mature ecosystem, strict types catch state-machine bugs at compile time. Alternative considered: Go (faster raw throughput but the team's Node fluency + Prisma's DX won out). |
| HTTP framework | **Fastify** | Among the fastest Node frameworks (~70k req/s), schema-first via JSON Schema/zod, plugins for rate-limit + websocket. Alternative: Express (slower, no native schema), uWebSockets.js (faster but rougher API). |
| Source-of-truth DB | **PostgreSQL + TimescaleDB** | ACID for state-machine + version-locked transitions; same DB doubles for time-series via the hypertable extension. One ops surface. Alternative: Postgres + InfluxDB (two DBs to operate); MySQL (worse JSON support; no TS). |
| Data lake | **MongoDB** | Schemaless `payload` is a perfect fit; bulk `insertMany` is fast; flexible secondary indexes for forensic queries. Alternative: Elasticsearch (great for search but heavyweight to operate); ClickHouse (excellent throughput but immutable rows make back-linking awkward). |
| Cache + queue + pub/sub | **Redis + BullMQ** | Three orthogonal capabilities in one binary. BullMQ on Redis Streams gives us retry, backoff, concurrency, and a DLQ out of the box. Alternative: Kafka (overkill for this use case, harder ops); RabbitMQ (no built-in cache). |
| Validation | **zod** | Single schema → runtime validation + TS type inference. Alternative: ajv (faster but two-step ergonomics); class-validator (decorator-heavy, awkward in Fastify). |
| Logging | **pino** | Among the fastest Node loggers, structured JSON, pino-pretty for dev. Alternative: winston (slower, more allocs). |
| Frontend framework | **React 18 + Vite** | Huge ecosystem, fast HMR, easy hosting. Alternative: HTMX (less interactive UX for the RCA form); Vue (fine, just less idiomatic for the team). |
| Styling | **Tailwind CSS** | No CSS file growth, dark theme primitives built in. Alternative: CSS-in-JS (runtime cost, bigger bundle). |
| Tests | **Vitest** | ESM-native, fast, drop-in `vi.fn()`. Alternative: Jest (slower in ESM, heavy config). |

## What I deliberately did not include

* **gRPC ingestion.** Tempting for high-throughput, but it adds a tooling
  surface (proto compilers, generated clients, more complex tests) for
  marginal wire-efficiency gains over batched JSON. The HTTP `/signals/batch`
  endpoint already supports up to 1k signals per request, which is the
  efficient path for high-volume clients.
* **Kafka.** Fantastic for log-style transport, but for a single-machine
  demo it'd dominate the ops surface. BullMQ on Redis Streams gives us the
  retry/DLQ semantics we actually need.
* **OpenTelemetry.** The throughput ticker + `/metrics` endpoint cover the
  spec. OTel would be the next thing to add for production, behind a feature
  flag — easy slot-in via `@opentelemetry/instrumentation-fastify`.
* **Auth.** The spec doesn't require it and adding it would dilute focus.
  In production, a JWT bearer or mTLS at the API layer is the right move.
