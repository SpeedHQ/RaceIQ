import type { ReactNode } from "react";

export function PitEstimateHeader({ title, pitBadge, children }: {
  title: string;
  pitBadge?: { label: string; color: string } | null;
  children?: ReactNode;
}) {
  return (
    <header className="flex min-h-8 items-center justify-between gap-2 border-b border-app-border px-2">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-app-text-muted">{title}{pitBadge && <span className="ml-2" style={{ color: pitBadge.color }}>{pitBadge.label}</span>}</h3>
      {children}
    </header>
  );
}
