import { useState } from "react";
import type { RawSignal, Severity } from "../api/client";

const SEV_COLOR: Record<Severity, string> = {
  P0: "text-rose-400",
  P1: "text-orange-400",
  P2: "text-yellow-300",
  P3: "text-emerald-400",
};

interface SignalListProps {
  signals: RawSignal[];
}

export function SignalList({ signals }: SignalListProps): JSX.Element {
  const [expanded, setExpanded] = useState<string | null>(null);

  return (
    <div className="bg-panel border border-edge rounded p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold text-slate-100">
          Raw Signals <span className="text-slate-500 font-normal">({signals.length})</span>
        </h3>
        <span className="text-[10px] text-slate-500 uppercase tracking-wider">data lake · MongoDB</span>
      </div>
      <div className="space-y-1 max-h-[480px] overflow-y-auto pr-2">
        {signals.length === 0 && (
          <div className="text-sm text-slate-500 py-6 text-center">No signals available.</div>
        )}
        {signals.map((s) => (
          <div
            key={s._id}
            className="border border-edge rounded text-xs"
          >
            <button
              onClick={() => setExpanded((id) => (id === s._id ? null : s._id))}
              className="w-full px-2 py-1.5 flex items-center gap-2 text-left hover:bg-panel2"
            >
              <span className={`font-mono ${SEV_COLOR[s.severity]}`}>{s.severity}</span>
              <span className="text-slate-300 truncate flex-1">{s.message}</span>
              <span className="text-slate-500 font-mono shrink-0">{new Date(s.receivedAt).toLocaleTimeString()}</span>
            </button>
            {expanded === s._id && (
              <pre className="px-3 py-2 bg-ink/60 border-t border-edge text-[11px] text-slate-300 overflow-x-auto whitespace-pre-wrap font-mono">
                {JSON.stringify({ payload: s.payload, componentId: s.componentId, _id: s._id }, null, 2)}
              </pre>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
