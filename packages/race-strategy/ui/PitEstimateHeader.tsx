import type { ReactNode } from "react";

export function PitEstimateHeader({ title, pitBadge, status, children }: {
  title: string;
  status?: ReactNode;
  pitBadge?: { label: string; color: string } | null;
  children?: ReactNode;
}) {
  return (
    <header className="flex min-h-8 items-center justify-between gap-2 border-b border-app-border px-2">
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="shrink-0 text-xs font-semibold uppercase tracking-wider text-app-text-muted">{title}{pitBadge && <span className="ml-2" style={{ color: pitBadge.color }}>{pitBadge.label}</span>}</h3>
        {status}
      </div>
      {children}
    </header>
  );
}
