import { useState, useEffect } from "react";
import { api, type Incident } from "../api/client";

const CATEGORIES = [
  "DB_CONNECTION_EXHAUSTION",
  "DEPENDENCY_OUTAGE",
  "BAD_DEPLOY",
  "CONFIG_DRIFT",
  "CAPACITY_EXCEEDED",
  "NETWORK_PARTITION",
  "AUTH_ISSUE",
  "QUEUE_BACKPRESSURE",
  "DATA_CORRUPTION",
  "OTHER",
];

function toLocalInput(iso: string | undefined | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  // datetime-local expects YYYY-MM-DDTHH:mm in local time
  const off = d.getTimezoneOffset() * 60_000;
  return new Date(d.getTime() - off).toISOString().slice(0, 16);
}

interface RcaFormProps {
  incident: Incident;
  onSaved: (i: Incident) => void;
}

export function RcaForm({ incident, onSaved }: RcaFormProps): JSX.Element {
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [rootCauseCategory, setRootCauseCategory] = useState("OTHER");
  const [fixApplied, setFixApplied] = useState("");
  const [preventionSteps, setPreventionSteps] = useState("");
  const [authoredBy, setAuthoredBy] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    setStartTime(toLocalInput(incident.rca?.startTime ?? incident.firstSeenAt));
    setEndTime(toLocalInput(incident.rca?.endTime ?? incident.resolvedAt ?? new Date().toISOString()));
    setRootCauseCategory(incident.rca?.rootCauseCategory ?? "OTHER");
    setFixApplied(incident.rca?.fixApplied ?? "");
    setPreventionSteps(incident.rca?.preventionSteps ?? "");
    setAuthoredBy(incident.rca?.authoredBy ?? "");
  }, [incident.id, incident.rca]);

  const save = async () => {
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await api.saveRca(incident.id, {
        startTime: new Date(startTime).toISOString(),
        endTime: new Date(endTime).toISOString(),
        rootCauseCategory,
        fixApplied,
        preventionSteps,
        authoredBy: authoredBy || undefined,
      });
      // Re-fetch incident so the form reflects server-side normalisation.
      const fresh = await api.getIncident(incident.id);
      onSaved(fresh);
      setSuccess("RCA saved.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-panel border border-edge rounded p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-100">Root Cause Analysis</h3>
        <span className="text-[10px] text-slate-500 uppercase tracking-wider">
          required to CLOSE
        </span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Incident start">
          <input
            type="datetime-local"
            value={startTime}
            onChange={(e) => setStartTime(e.target.value)}
            className="bg-panel2 border border-edge rounded px-2 py-1.5 w-full text-sm"
          />
        </Field>
        <Field label="Incident end">
          <input
            type="datetime-local"
            value={endTime}
            onChange={(e) => setEndTime(e.target.value)}
            className="bg-panel2 border border-edge rounded px-2 py-1.5 w-full text-sm"
          />
        </Field>
      </div>
      <Field label="Root cause category">
        <select
          value={rootCauseCategory}
          onChange={(e) => setRootCauseCategory(e.target.value)}
          className="bg-panel2 border border-edge rounded px-2 py-1.5 w-full text-sm"
        >
          {CATEGORIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </Field>
      <Field label="Fix applied">
        <textarea
          rows={3}
          value={fixApplied}
          onChange={(e) => setFixApplied(e.target.value)}
          placeholder="What was changed to remediate the incident?"
          className="bg-panel2 border border-edge rounded px-2 py-1.5 w-full text-sm font-mono"
        />
      </Field>
      <Field label="Prevention steps">
        <textarea
          rows={3}
          value={preventionSteps}
          onChange={(e) => setPreventionSteps(e.target.value)}
          placeholder="What will keep this from recurring?"
          className="bg-panel2 border border-edge rounded px-2 py-1.5 w-full text-sm font-mono"
        />
      </Field>
      <Field label="Authored by (optional)">
        <input
          type="text"
          value={authoredBy}
          onChange={(e) => setAuthoredBy(e.target.value)}
          className="bg-panel2 border border-edge rounded px-2 py-1.5 w-full text-sm"
        />
      </Field>

      <div className="flex items-center gap-3">
        <button
          onClick={save}
          disabled={busy}
          className="px-3 py-1.5 rounded bg-sky-500/15 border border-sky-500/40 text-sky-300 hover:bg-sky-500/25 text-sm disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save RCA"}
        </button>
        {success && <span className="text-xs text-emerald-400">{success}</span>}
        {error && <span className="text-xs text-rose-400">{error}</span>}
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="text-[10px] uppercase tracking-wider text-slate-500">{label}</span>
      <div className="mt-1">{children}</div>
    </label>
  );
}
