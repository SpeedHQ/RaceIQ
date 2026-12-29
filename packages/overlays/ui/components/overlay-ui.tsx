import type { ReactNode } from "react";
import { cn } from "@raceiq/frontend-pure/class-names";
import { formatLapTime } from "@raceiq/client-platform/format/format";

export const DASH = "—";

export function formatOverlayLapTime(seconds: number | undefined): string {
  return seconds === undefined || seconds <= 0 ? DASH : formatLapTime(seconds);
}

export function formatOverlayFixed(value: number | undefined, digits: number): string {
  return value === undefined ? DASH : value.toFixed(digits);
}

export function formatOverlayDelta(seconds: number | undefined, digits = 3): string {
  if (seconds === undefined) return DASH;
  return `${seconds > 0 ? "+" : seconds < 0 ? "−" : "±"}${Math.abs(seconds).toFixed(digits)}`;
}

export function deltaColor(seconds: number | undefined): string {
  return seconds === undefined || seconds === 0 ? "var(--app-text)" : seconds < 0 ? "var(--delta-gain)" : "var(--delta-loss)";
}

export function OverlayPanel({ title, meta, children, className, bodyClassName }: {
  title?: string;
  meta?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section aria-label={title} className={cn("flex h-full w-full min-w-0 flex-col overflow-hidden text-app-text", className)}>
      {title && (
        <header className="flex h-8 shrink-0 items-center gap-2 px-3.5">
          <h2 className="truncate text-app-detail font-medium text-app-text-secondary">{title}</h2>
          {meta !== undefined && <div className="ml-auto flex shrink-0 items-center gap-2 text-app-label tabular-nums text-app-text-muted">{meta}</div>}
        </header>
      )}
      <div className={cn("min-h-0 flex-1", bodyClassName)}>{children}</div>
    </section>
  );
}

export function OverlayLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("text-app-label text-app-text-muted", className)}>{children}</div>;
}

export function OverlayNotice({ children }: { children: ReactNode }) {
  return <p role="status" className="flex h-full items-center justify-center px-4 text-center text-app-detail text-app-text-muted">{children}</p>;
}

export function OverlayMeter({ value, color, className, label }: { value: number | undefined; color: string; className?: string; label?: string }) {
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === undefined ? undefined : Math.round(value)}
      className={cn("h-1.5 w-full overflow-hidden bg-app-selected", className)}
    >
      {value !== undefined && <div className="h-full transition-[width] duration-100 ease-linear" style={{ width: `${Math.max(0, Math.min(100, value))}%`, backgroundColor: color }} />}
    </div>
  );
}

export function OverlayStat({ label, value, unit, color, className, valueClassName }: {
  label: string;
  value: ReactNode;
  unit?: string;
  color?: string;
  className?: string;
  valueClassName?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <OverlayLabel>{label}</OverlayLabel>
      <div className={cn("mt-1 truncate text-app-visualization-value font-semibold leading-none tabular-nums", valueClassName, value === DASH && "font-light text-app-text-muted")} style={color ? { color } : undefined}>
        {value}
        {unit && <span className="ml-1 text-app-label font-normal text-app-text-muted">{unit}</span>}
      </div>
    </div>
  );
}
