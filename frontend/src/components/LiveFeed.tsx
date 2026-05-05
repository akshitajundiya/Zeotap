import { type Incident, type Severity } from "../api/client";

const SEV_RANK: Record<Severity, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

const SEV_BADGE: Record<Severity, string> = {
  P0: "bg-rose-500/20 text-rose-300 border-rose-500/40",
  P1: "bg-orange-500/20 text-orange-300 border-orange-500/40",
  P2: "bg-yellow-500/20 text-yellow-200 border-yellow-500/40",
  P3: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
};

const STATE_BADGE: Record<string, string> = {
  OPEN: "bg-rose-500/15 text-rose-300",
  INVESTIGATING: "bg-amber-500/15 text-amber-300",
  RESOLVED: "bg-sky-500/15 text-sky-300",
  CLOSED: "bg-slate-600/30 text-slate-300",
};

interface LiveFeedProps {
  incidents: Incident[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function LiveFeed({ incidents, selectedId, onSelect }: LiveFeedProps): JSX.Element {
  const sorted = [...incidents].sort((a, b) => {
    const r = SEV_RANK[a.severity] - SEV_RANK[b.severity];
    if (r !== 0) return r;
    return new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime();
  });

  if (sorted.length === 0) {
    return (
      <div className="p-8 text-center text-sm text-slate-500">
        No incidents — system is healthy 🌿
      </div>
    );
  }

  return (
    <ul className="overflow-y-auto flex-1">
      {sorted.map((i) => (
        <li
          key={i.id}
          onClick={() => onSelect(i.id)}
          className={[
            "px-4 py-3 border-b border-edge cursor-pointer hover:bg-panel2 transition-colors",
            selectedId === i.id ? "bg-panel2 ring-1 ring-inset ring-sky-500/40" : "",
          ].join(" ")}
        >
          <div className="flex items-center gap-2">
            <span className={`text-[10px] px-1.5 py-0.5 rounded border font-mono ${SEV_BADGE[i.severity]}`}>
              {i.severity}
            </span>
            <span className={`text-[10px] px-1.5 py-0.5 rounded ${STATE_BADGE[i.state] ?? "bg-slate-700 text-slate-200"}`}>
              {i.state}
            </span>
            <span className="ml-auto text-[10px] text-slate-500">{relTime(i.lastSeenAt)}</span>
          </div>
          <div className="mt-1.5 text-sm text-slate-100 line-clamp-2">{i.title}</div>
          <div className="mt-1 text-[11px] text-slate-400 flex items-center gap-2">
            <span className="font-mono">{i.componentType}</span>
            <span className="opacity-50">·</span>
            <span className="font-mono truncate">{i.componentId}</span>
            <span className="opacity-50">·</span>
            <span>{i.signalCount} signal{i.signalCount === 1 ? "" : "s"}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function relTime(iso: string): string {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 60) return `${Math.floor(d)}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return new Date(iso).toLocaleString();
}
