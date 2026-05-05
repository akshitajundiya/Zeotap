import { useEffect, useMemo, useState } from "react";
import { api, type Incident, openWebsocket } from "./api/client";
import { LiveFeed } from "./components/LiveFeed";
import { IncidentDetail } from "./components/IncidentDetail";
import { Header } from "./components/Header";
import { ThroughputBar } from "./components/ThroughputBar";

export function App(): JSX.Element {
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [filterSeverity, setFilterSeverity] = useState<string>("ALL");
  const [filterState, setFilterState] = useState<string>("ACTIVE");

  // Initial fetch + light polling fallback (every 15s) in case WS drops.
  useEffect(() => {
    let mounted = true;
    const refresh = () => {
      api.listIncidents()
        .then((r) => { if (mounted) setIncidents(r.items); })
        .catch(() => undefined);
    };
    refresh();
    const t = setInterval(refresh, 15_000);
    return () => { mounted = false; clearInterval(t); };
  }, []);

  // WebSocket — push-driven update.
  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const connect = () => {
      ws = openWebsocket(() => {
        // Any inbound message → refresh list. The events are coarse-grained.
        api.listIncidents().then((r) => setIncidents(r.items)).catch(() => undefined);
      });
      ws.addEventListener("open", () => setWsConnected(true));
      ws.addEventListener("close", () => {
        setWsConnected(false);
        retry = setTimeout(connect, 2000);
      });
      ws.addEventListener("error", () => ws?.close());
    };
    connect();
    return () => {
      if (retry) clearTimeout(retry);
      ws?.close();
    };
  }, []);

  const visible = useMemo(() => {
    return incidents.filter((i) => {
      if (filterSeverity !== "ALL" && i.severity !== filterSeverity) return false;
      if (filterState === "ACTIVE" && i.state === "CLOSED") return false;
      if (filterState !== "ACTIVE" && filterState !== "ALL" && i.state !== filterState) return false;
      return true;
    });
  }, [incidents, filterSeverity, filterState]);

  const onTransitioned = (updated: Incident) => {
    setIncidents((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Header wsConnected={wsConnected} />
      <ThroughputBar />
      <main className="flex-1 grid grid-cols-1 lg:grid-cols-[420px_1fr] gap-0 overflow-hidden">
        <aside className="border-r border-edge bg-panel min-h-0 flex flex-col">
          <div className="px-4 py-3 border-b border-edge flex items-center gap-2 text-sm">
            <select
              value={filterSeverity}
              onChange={(e) => setFilterSeverity(e.target.value)}
              className="bg-panel2 border border-edge rounded px-2 py-1"
            >
              <option value="ALL">All severities</option>
              <option>P0</option><option>P1</option><option>P2</option><option>P3</option>
            </select>
            <select
              value={filterState}
              onChange={(e) => setFilterState(e.target.value)}
              className="bg-panel2 border border-edge rounded px-2 py-1"
            >
              <option value="ACTIVE">Active</option>
              <option value="OPEN">Open</option>
              <option value="INVESTIGATING">Investigating</option>
              <option value="RESOLVED">Resolved</option>
              <option value="CLOSED">Closed</option>
              <option value="ALL">All</option>
            </select>
            <span className="ml-auto text-xs text-slate-400">{visible.length} shown</span>
          </div>
          <LiveFeed incidents={visible} selectedId={selected} onSelect={setSelected} />
        </aside>
        <section className="min-h-0 overflow-y-auto">
          {selected ? (
            <IncidentDetail
              key={selected}
              id={selected}
              onTransitioned={onTransitioned}
            />
          ) : (
            <Empty />
          )}
        </section>
      </main>
    </div>
  );
}

function Empty(): JSX.Element {
  return (
    <div className="h-full flex flex-col items-center justify-center text-center p-8 text-slate-400">
      <div className="text-3xl mb-2 font-mono tracking-tight">—</div>
      <div className="text-lg font-semibold text-slate-200">Select an incident</div>
      <p className="mt-2 max-w-md text-sm">
        Pick an incident from the live feed on the left to view raw signals, dispatched alerts,
        the workflow state, and the RCA form.
      </p>
    </div>
  );
}
