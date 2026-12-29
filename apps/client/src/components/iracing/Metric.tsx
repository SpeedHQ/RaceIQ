export function Metric({ label, value, unit, prominent = false }: { label: string; value: string; unit?: string; prominent?: boolean }) {
  return <div className="flex min-w-0 flex-col justify-center rounded-lg border border-app-border bg-app-surface/40 p-3">
    <div className="text-xs uppercase tracking-wide text-app-text-muted">{label}</div>
    <div className="mt-1 flex items-baseline gap-1 truncate font-mono tabular-nums text-app-text">
      <span className={`${prominent ? "text-4xl" : "text-xl"} font-semibold`}>{value}</span>{unit && <span className="text-xs text-app-text-dim">{unit}</span>}
    </div>
  </div>;
}
