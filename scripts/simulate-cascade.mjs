#!/usr/bin/env node
// Simulates a realistic stack cascade failure to demonstrate the IMS end-to-end:
//
//   Phase 1 (t=0..3s)    : RDBMS_PRIMARY_01 starts erroring (P0).      ← root cause
//   Phase 2 (t=3..8s)    : MCP_HOST_01 connection-pool exhaustion (P1) ← downstream
//   Phase 3 (t=5..12s)   : CACHE_CLUSTER_01 latency spike (P2)         ← noisy debounce target
//   Phase 4 (t=8..14s)   : QUEUE_INGEST_01 lag building (P1)
//   Phase 5 (t=12..15s)  : API_GATEWAY_01 5xx burst (P0)
//
// Phase 3 floods 600 signals in ~7s for the same component to demonstrate
// debouncing — they should collapse into ONE incident with signalCount=600.
//
// Usage:
//   node scripts/simulate-cascade.mjs              # default localhost:4000
//   IMS_URL=http://host:4000 node scripts/...      # override
//   node scripts/simulate-cascade.mjs --burst      # also fire a 10k signal burst at the end
//
// No external deps — pure Node.js fetch.

import { setTimeout as sleep } from "node:timers/promises";

const URL = process.env.IMS_URL ?? "http://localhost:4000";
const ARGS = new Set(process.argv.slice(2));
const DO_BURST = ARGS.has("--burst");

async function send(signal) {
  try {
    const res = await fetch(`${URL}/signals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(signal),
    });
    if (res.status >= 400 && res.status !== 429) {
      const text = await res.text();
      console.warn(`!! ${res.status} ${text}`);
    }
    return res.status;
  } catch (err) {
    console.warn(`!! network: ${err.message}`);
    return 0;
  }
}

async function batch(signals) {
  try {
    const res = await fetch(`${URL}/signals/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signals }),
    });
    return res.status;
  } catch (err) {
    return 0;
  }
}

async function fire(componentId, componentType, severity, message, payload) {
  return send({ componentId, componentType, severity, message, payload });
}

async function phase1() {
  console.log("\n╔═ Phase 1: RDBMS primary failure (root cause) ═╗");
  for (let i = 0; i < 8; i++) {
    await fire(
      "RDBMS_PRIMARY_01",
      "RDBMS",
      "P0",
      `connection refused: too_many_connections (current=400 max=400)`,
      { errno: 1040, host: "rdbms-primary-01.prod", attempt: i + 1 },
    );
    await sleep(300);
  }
}

async function phase2() {
  console.log("\n╔═ Phase 2: MCP host pool exhaustion ═╗");
  for (let i = 0; i < 12; i++) {
    await fire(
      "MCP_HOST_01",
      "MCP_HOST",
      "P1",
      "MCP tool invocation timeout: rdbms-tool unreachable",
      { tool: "rdbms-query", upstream: "RDBMS_PRIMARY_01", durationMs: 5000 + i * 100 },
    );
    await sleep(400);
  }
}

async function phase3() {
  console.log("\n╔═ Phase 3: Cache cluster flood (debounce demo, 600 signals) ═╗");
  // Demonstrates the 100-in-10s debouncing rule: this all collapses into ONE incident.
  let n = 0;
  const total = 600;
  const durationMs = 7000;
  const intervalMs = durationMs / total;
  while (n < total) {
    const burst = [];
    for (let i = 0; i < 10 && n < total; i++, n++) {
      burst.push({
        componentId: "CACHE_CLUSTER_01",
        componentType: "CACHE",
        severity: "P2",
        message: `redis read latency p99=${(80 + Math.random() * 240).toFixed(0)}ms`,
        payload: { node: `redis-${(n % 3) + 1}`, op: "GET", seq: n },
      });
    }
    await batch(burst);
    if (n % 100 === 0) console.log(`   sent ${n}/${total} cache signals`);
    await sleep(intervalMs * 10);
  }
}

async function phase4() {
  console.log("\n╔═ Phase 4: Queue lag ═╗");
  for (let i = 0; i < 8; i++) {
    await fire(
      "QUEUE_INGEST_01",
      "QUEUE",
      "P1",
      `consumer lag exceeded: lag=${5000 + i * 1500}, threshold=5000`,
      { topic: "ingest.events", lag: 5000 + i * 1500 },
    );
    await sleep(500);
  }
}

async function phase5() {
  console.log("\n╔═ Phase 5: API gateway 5xx burst ═╗");
  for (let i = 0; i < 6; i++) {
    await fire(
      "API_GATEWAY_01",
      "API",
      "P0",
      "upstream returned 503 — RDBMS unavailable",
      { route: "/v1/users", upstreamStatus: 503, requestId: `r-${Date.now()}-${i}` },
    );
    await sleep(500);
  }
}

async function burst() {
  console.log("\n╔═ Bonus: 10,000-signal burst (load test mode) ═╗");
  const signals = [];
  for (let i = 0; i < 1000; i++) {
    signals.push({
      componentId: `STRESS_TEST_NODE_${i % 5}`,
      componentType: "API",
      severity: "P3",
      message: `synthetic signal #${i}`,
      payload: { i },
    });
  }
  // Fire 10 batches of 1k = 10k signals as fast as the loop will run.
  const t0 = Date.now();
  await Promise.all(Array.from({ length: 10 }, () => batch(signals)));
  const dt = (Date.now() - t0) / 1000;
  console.log(`   sent 10,000 signals in ${dt.toFixed(2)}s (≈ ${(10000 / dt).toFixed(0)}/s)`);
}

async function main() {
  console.log(`▶ targeting ${URL}`);
  console.log("ℹ Open http://localhost:5173 to watch incidents appear in real time.\n");

  await phase1();
  await Promise.all([phase2(), phase3()]);    // overlap downstream + flood
  await phase4();
  await phase5();
  if (DO_BURST) await burst();

  console.log("\n✓ simulation complete. Check the dashboard.");
}

main().catch((err) => { console.error(err); process.exit(1); });
