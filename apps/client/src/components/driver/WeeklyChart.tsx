import type { ReactNode } from "react";
import { formatDate, formatNumber } from "./format";

interface WeeklyValue {
  from: string;
  value: number | null;
}

interface WeeklyChartProps {
  weeks: WeeklyValue[];
  /** Which end of the scale is drawn at the top. */
  best: "lowest" | "highest";
  /** Smallest span the height stands for, so equal values do not divide by zero. */
  minRange: number;
  showScale?: boolean;
  caption: ReactNode;
  /** Read out in place of the drawing. */
  summary: string;
  /** Shown over the empty frame when no week has a value. */
  empty: string;
}

const EDGE = "stroke-app-border";

export function WeeklyChart({ weeks, best, minRange, showScale = false, caption, summary, empty }: WeeklyChartProps) {
  const values = weeks.flatMap(({ value }) => (value === null ? [] : [value]));
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = Math.max(max - min, minRange);
  const points = weeks.map(({ from, value }, index) =>
    value === null ? null : { from, x: `${(index / Math.max(weeks.length - 1, 1)) * 100}%`, y: `${((best === "lowest" ? value - min : max - value) / range) * 100}%` },
  );
  const first = weeks.at(0);
  const last = weeks.at(-1);
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex flex-1 gap-2">
        {showScale && (
          <p aria-hidden="true" className="flex w-6 shrink-0 flex-col justify-between text-app-detail tabular-nums text-app-text-muted">
            <span>{values.length > 0 && formatNumber(max)}</span>
            <span>{max > min && formatNumber(min)}</span>
          </p>
        )}
        <div className="relative min-h-[120px] min-w-0 flex-1">
          <div className="absolute inset-2">
            <svg className="size-full overflow-visible" aria-hidden="true">
              {values.length === 0 && (
                <>
                  <line x1="0" y1="0" x2="100%" y2="0" className={EDGE} />
                  <line x1="0" y1="100%" x2="100%" y2="100%" className={EDGE} />
                </>
              )}
              {points.map((point, index) => {
                const previous = points[index - 1];
                return point && previous ? <line key={point.from} x1={previous.x} y1={previous.y} x2={point.x} y2={point.y} strokeLinecap="round" className="stroke-app-accent stroke-2" /> : null;
              })}
              {points.map((point) => point && <circle key={point.from} cx={point.x} cy={point.y} r="3.5" className="fill-app-accent" />)}
            </svg>
          </div>
          {values.length === 0 ? <p className="absolute inset-0 grid place-content-center px-3 text-center text-balance text-app-text-secondary">{empty}</p> : <p className="sr-only">{summary}</p>}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-x-3.5 text-app-detail text-app-text-muted">
        {first && <span className="tabular-nums">{formatDate(first.from)}</span>}
        <span className="@max-[767px]/workspace:order-last @max-[767px]/workspace:basis-full">{caption}</span>
        {last && <span className="tabular-nums">{formatDate(last.from)}</span>}
      </div>
    </div>
  );
}
