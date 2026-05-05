import { useState } from "react";
import { api, type Incident, type IncidentState } from "../api/client";

const NEXT: Record<IncidentState, IncidentState[]> = {
  OPEN: ["INVESTIGATING", "RESOLVED"],
  INVESTIGATING: ["OPEN", "RESOLVED"],
  RESOLVED: ["INVESTIGATING", "CLOSED"],
  CLOSED: [],
};

const LABEL: Record<IncidentState, string> = {
  OPEN: "Open",
  INVESTIGATING: "Investigating",
  RESOLVED: "Resolved",
  CLOSED: "Closed",
};

interface TransitionBarProps {
  incident: Incident;
  onSuccess: (i: Incident) => void;
}

export function TransitionBar({ incident, onSuccess }: TransitionBarProps): JSX.Element {
  const [busy, setBusy] = useState<IncidentState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const next = NEXT[incident.state];

  const move = async (to: IncidentState) => {
    setBusy(to);
    setError(null);
    try {
      // CLOSE requires an RCA — pass it from the existing record if one is saved.
      // The server validates it again as the source of truth.
      const rca = to === "CLOSED" && incident.rca
        ? {
            startTime: incident.rca.startTime,
            endTime: incident.rca.endTime,
            rootCauseCategory: incident.rca.rootCauseCategory,
            fixApplied: incident.rca.fixApplied,
            preventionSteps: incident.rca.preventionSteps,
            authoredBy: incident.rca.authoredBy ?? undefined,
          }
        : undefined;
      const updated = await api.transition(incident.id, to, rca, incident.version);
      onSuccess(updated);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="bg-panel border border-edge rounded p-3">
      <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-2">Workflow</div>
      <div className="flex flex-wrap items-center gap-2">
        {next.length === 0 && (
          <span className="text-sm text-slate-400">Terminal state — no further transitions.</span>
        )}
        {next.map((to) => (
          <button
            key={to}
            disabled={busy !== null}
            onClick={() => move(to)}
            className={[
              "px-3 py-1.5 rounded text-sm border transition-colors disabled:opacity-50",
              to === "CLOSED"
                ? "bg-emerald-500/10 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/20"
                : "bg-panel2 border-edge text-slate-200 hover:bg-edge",
            ].join(" ")}
          >
            {busy === to ? "…" : `→ ${LABEL[to]}`}
          </button>
        ))}
      </div>
      {error && <div className="mt-2 text-xs text-rose-400">{error}</div>}
      {incident.state === "RESOLVED" && !incident.rca && (
        <div className="mt-2 text-xs text-amber-300">
          Save the RCA below before moving to <span className="font-mono">CLOSED</span>.
        </div>
      )}
    </div>
  );
}
