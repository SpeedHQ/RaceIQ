import type { CSSProperties } from "react";
import { cn } from "@raceiq/frontend-pure/class-names";

const MARKER = "size-2.5 rounded-full border-2 border-app-accent";

/** The dot for the starting value (hollow) or the new value (filled). */
export function ValueMarker({ filled, className }: { filled: boolean; className?: string }) {
  return <span aria-hidden="true" data-marker={filled ? "to" : "from"} className={cn(MARKER, filled ? "bg-app-accent" : "bg-app-surface", className)} />;
}

function percent(value: number, min: number, max: number): string {
  const share = (value - min) / (max - min);
  return `${Math.min(1, Math.max(0, share)) * 100}%`;
}

/** Two values on one axis. Values outside it sit at its ends, so callers must print the real numbers. */
export function ValueTrack({ min, max, from, to }: { min: number; max: number; from: number; to: number }) {
  const start = percent(from, min, max);
  const end = percent(to, min, max);
  return (
    <div aria-hidden="true" data-slot="value-track" className="px-1.5">
      <div className="relative h-3" style={{ "--from": start, "--to": end } as CSSProperties}>
        <div className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-app-border" />
        <ValueMarker filled={false} className="absolute top-1/2 left-(--from) -translate-1/2" />
        <ValueMarker
          filled
          className="absolute top-1/2 left-(--to) -translate-1/2 motion-safe:transition-[left] motion-safe:duration-500 motion-safe:starting:left-(--from)"
        />
      </div>
    </div>
  );
}
