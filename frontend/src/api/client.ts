// API client — thin wrapper around fetch. Uses Vite's /api proxy in dev,
// and resolves to the backend host in production via window.location.

const API_BASE = (() => {
  if (typeof window === "undefined") return "/api";
  // dev: Vite proxies /api → http://localhost:4000
  // prod: containerised — frontend nginx proxies /api → backend:4000 (see nginx.conf)
  return "/api";
})();

export type Severity = "P0" | "P1" | "P2" | "P3";
export type IncidentState = "OPEN" | "INVESTIGATING" | "RESOLVED" | "CLOSED";
export type ComponentType = "API" | "MCP_HOST" | "CACHE" | "QUEUE" | "RDBMS" | "NOSQL";

export interface Incident {
  id: string;
  componentId: string;
  componentType: ComponentType;
  severity: Severity;
  state: IncidentState;
  title: string;
  signalCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  closedAt: string | null;
  mttrSeconds: number | null;
  alertsDispatched: { channel: string; dispatchedAt: string }[];
  rca?: RCA | null;
  signalRefs?: { id: string; mongoId: string; receivedAt: string; severity: Severity }[];
  version: number;
}

export interface RCA {
  id: string;
  incidentId: string;
  startTime: string;
  endTime: string;
  rootCauseCategory: string;
  fixApplied: string;
  preventionSteps: string;
  authoredBy: string | null;
}

export interface RawSignal {
  _id: string;
  componentId: string;
  componentType: ComponentType;
  severity: Severity;
  message: string;
  payload: Record<string, unknown>;
  receivedAt: string;
}

async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let body: unknown = null;
    try { body = await res.json(); } catch { /* ignore */ }
    const msg = (body as { error?: string } | null)?.error ?? res.statusText;
    throw new Error(`${res.status} ${typeof msg === "string" ? msg : JSON.stringify(msg)}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () => http<{ status: string }>("/health"),
  metrics: () => http<{ ingestion: Record<string, number>; consumer: Record<string, number>; buffer: Record<string, number> }>("/metrics"),

  listIncidents: () => http<{ items: Incident[]; total?: number; source: string }>("/incidents"),
  getIncident: (id: string) => http<Incident>(`/incidents/${id}`),
  getSignals: (id: string) => http<{ items: RawSignal[] }>(`/incidents/${id}/signals?limit=200`),

  transition: (id: string, to: IncidentState, rca?: Partial<RCA>, expectedVersion?: number) =>
    http<Incident>(`/incidents/${id}/transition`, {
      method: "POST",
      body: JSON.stringify({ to, rca, expectedVersion }),
    }),

  saveRca: (id: string, rca: Partial<RCA>) =>
    http<RCA>(`/incidents/${id}/rca`, {
      method: "POST",
      body: JSON.stringify(rca),
    }),

  ingest: (signal: { componentId: string; componentType: ComponentType; severity: Severity; message: string; payload?: object }) =>
    http<{ accepted: boolean }>("/signals", { method: "POST", body: JSON.stringify(signal) }),
};

export function openWebsocket(onMessage: (msg: unknown) => void): WebSocket {
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  const url = `${proto}://${window.location.host}/ws`;
  const ws = new WebSocket(url);
  ws.addEventListener("message", (e) => {
    try { onMessage(JSON.parse(e.data)); } catch { /* keepalive frames */ }
  });
  return ws;
}
