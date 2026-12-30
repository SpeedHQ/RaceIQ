import type { ReactNode } from "react";

export function Metric({ label, value, unit }: { label: string; value: string | undefined; unit?: string }) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-app-subtext text-app-text-secondary">{label}</dt>
      <dd className="text-app-title font-semibold whitespace-nowrap tabular-nums">
        {value ?? "—"}{value !== undefined && unit && <span className="ml-1 text-app-label font-normal text-app-text-secondary">{unit}</span>}
      </dd>
    </div>
  );
}

export function Metrics({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 gap-x-4 gap-y-3 @min-[768px]/workspace:grid-cols-4">{children}</dl>;
}
