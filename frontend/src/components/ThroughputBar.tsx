import { useEffect, useState } from "react";
import { api } from "../api/client";

interface MetricsView {
  in: number;
  out: number;
  bufFill: number;
  dropped: number;
  rateLimited: number;
  failures: number;
}

export function ThroughputBar(): JSX.Element {
  const [view, setView] = useState<MetricsView>({
    in: 0, out: 0, bufFill: 0, dropped: 0, rateLimited: 0, failures: 0,
  });

  useEffect(() => {
    let prev: { accepted: number; processed: number } | null = null;
    let prevTs = Date.now();

    const tick = async () => {
      try {
        const m = await api.metrics();
        const now = Date.now();
        const dt = (now - prevTs) / 1000;
        prevTs = now;
        const accepted = m.ingestion.acceptedTotal ?? 0;
        const processed = m.consumer.processedTotal ?? 0;

        if (prev) {
          setView({
            in: Math.max(0, Math.round((accepted - prev.accepted) / dt)),
            out: Math.max(0, Math.round((processed - prev.processed) / dt)),
            bufFill: Math.round((m.buffer.utilization ?? 0) * 100),
            dropped: m.buffer.dropped ?? 0,
            rateLimited: m.ingestion.rateLimitedTotal ?? 0,
            failures: m.ingestion.flushFailures ?? 0,
          });
        }
        prev = { accepted, processed };
      } catch { /* backend may be still booting */ }
    };

    tick();
    const t = setInterval(tick, 2000);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="border-b border-edge bg-panel2 px-4 py-2 flex flex-wrap items-center gap-x-6 gap-y-1 text-xs font-mono">
      <Stat label="ingest"  value={`${view.in}/s`} accent="text-emerald-400" />
      <Stat label="process" value={`${view.out}/s`} accent="text-sky-400" />
      <Stat label="buffer" value={`${view.bufFill}%`} accent={view.bufFill > 80 ? "text-rose-400" : "text-slate-200"} />
      <Stat label="dropped" value={view.dropped.toLocaleString()} accent={view.dropped > 0 ? "text-amber-400" : "text-slate-400"} />
      <Stat label="429" value={view.rateLimited.toLocaleString()} accent="text-slate-400" />
      <Stat label="flush-fail" value={view.failures.toLocaleString()} accent={view.failures > 0 ? "text-rose-400" : "text-slate-400"} />
    </div>
  );
}

function Stat({ label, value, accent }: { label: string; value: string; accent: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="text-slate-500 uppercase tracking-wider">{label}</span>
      <span className={accent}>{value}</span>
    </div>
  );
}
