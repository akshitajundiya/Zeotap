import { useEffect, useState } from "react";
import { api, type Incident, type RawSignal } from "../api/client";
import { RcaForm } from "./RcaForm";
import { TransitionBar } from "./TransitionBar";
import { SignalList } from "./SignalList";

interface DetailProps {
  id: string;
  onTransitioned: (i: Incident) => void;
}

export function IncidentDetail({ id, onTransitioned }: DetailProps): JSX.Element {
  const [incident, setIncident] = useState<Incident | null>(null);
  const [signals, setSignals] = useState<RawSignal[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = async () => {
    setLoading(true);
    try {
      const [inc, sig] = await Promise.all([api.getIncident(id), api.getSignals(id)]);
      setIncident(inc);
      setSignals(sig.items);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id]);

  if (loading && !incident) return <div className="p-6 text-slate-400 text-sm">Loading…</div>;
  if (error) return <div className="p-6 text-rose-400 text-sm">Error: {error}</div>;
  if (!incident) return <div className="p-6 text-slate-400 text-sm">Not found.</div>;

  return (
    <div className="p-6 space-y-6 max-w-5xl mx-auto">
      <header>
        <h1 className="text-xl font-semibold text-slate-100 leading-tight">{incident.title}</h1>
        <div className="mt-1 text-xs text-slate-400 font-mono">
          {incident.componentType} · {incident.componentId} · id:{incident.id}
        </div>
        <dl className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <Field label="Severity" value={incident.severity} />
          <Field label="State" value={incident.state} />
          <Field label="Signals" value={String(incident.signalCount)} />
          <Field
            label="MTTR"
            value={incident.mttrSeconds == null ? "—" : formatDuration(incident.mttrSeconds)}
          />
          <Field label="First seen" value={new Date(incident.firstSeenAt).toLocaleString()} />
          <Field label="Last seen" value={new Date(incident.lastSeenAt).toLocaleString()} />
          <Field
            label="Resolved"
            value={incident.resolvedAt ? new Date(incident.resolvedAt).toLocaleString() : "—"}
          />
          <Field
            label="Closed"
            value={incident.closedAt ? new Date(incident.closedAt).toLocaleString() : "—"}
          />
        </dl>
        {incident.alertsDispatched.length > 0 && (
          <div className="mt-4 text-xs text-slate-400 flex flex-wrap gap-2">
            <span className="text-slate-500 uppercase tracking-wider">Alerts dispatched</span>
            {incident.alertsDispatched.map((a, idx) => (
              <span
                key={idx}
                className="px-2 py-0.5 rounded bg-panel2 border border-edge font-mono"
                title={a.dispatchedAt}
              >
                {a.channel}
              </span>
            ))}
          </div>
        )}
      </header>

      <TransitionBar
        incident={incident}
        onSuccess={(updated) => {
          setIncident(updated);
          onTransitioned(updated);
        }}
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <RcaForm
          incident={incident}
          onSaved={(updated) => {
            setIncident(updated);
            onTransitioned(updated);
          }}
        />
        <SignalList signals={signals} />
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-panel border border-edge rounded p-3">
      <div className="text-[10px] uppercase tracking-wider text-slate-500">{label}</div>
      <div className="mt-1 text-sm text-slate-100 font-mono">{value}</div>
    </div>
  );
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}
