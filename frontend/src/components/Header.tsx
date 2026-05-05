interface HeaderProps {
  wsConnected: boolean;
}

export function Header({ wsConnected }: HeaderProps): JSX.Element {
  return (
    <header className="border-b border-edge bg-panel px-4 py-3 flex items-center gap-3">
      <div className="flex items-center gap-2">
        <div className="w-7 h-7 rounded bg-gradient-to-br from-rose-500 to-amber-500 grid place-items-center text-white font-bold text-xs">
          IMS
        </div>
        <div className="font-semibold tracking-tight">Incident Management System</div>
      </div>
      <span className="ml-auto flex items-center gap-2 text-xs">
        <span
          className={`live-dot inline-block w-2 h-2 rounded-full ${wsConnected ? "bg-emerald-500" : "bg-slate-500"}`}
        />
        <span className={wsConnected ? "text-emerald-400" : "text-slate-400"}>
          {wsConnected ? "live" : "reconnecting…"}
        </span>
      </span>
    </header>
  );
}
