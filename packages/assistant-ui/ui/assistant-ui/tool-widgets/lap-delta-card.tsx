import { m } from "@raceiq/client-platform/messages";
import { cn } from "@raceiq/frontend-pure/class-names";
import type { LapDelta } from "./lap-delta-rows";
import { WidgetCard } from "./widget-card";
import { formatDelta } from "./widget-format";

const SCROLL_ABOVE_ROWS = 12;

function DeltaBar({ seconds, largest }: { seconds: number; largest: number }) {
  return (
    <span aria-hidden="true" className="relative block h-2.5">
      <span className="absolute inset-y-0 left-1/2 w-px bg-app-border" />
      {seconds !== 0 && (
        <span
          data-delta={seconds < 0 ? "gain" : "loss"}
          className={cn("absolute inset-y-0.5 min-w-0.5", seconds < 0 ? "right-1/2 rounded-l-sm bg-status-success" : "left-1/2 rounded-r-sm bg-status-danger")}
          style={{ width: `${(Math.abs(seconds) / largest) * 50}%` }}
        />
      )}
    </span>
  );
}

function DeltaValue({ seconds }: { seconds: number }) {
  if (seconds === 0) return <span className="tabular-nums">{formatDelta(seconds)}</span>;
  const gained = seconds < 0;
  return (
    <span className={cn("tabular-nums", gained ? "text-status-success" : "text-status-danger")}>
      {formatDelta(seconds)} {gained ? m.ai_widget_gained() : m.ai_widget_lost()}
    </span>
  );
}

function DeltaRow({ row, largest, isBiggest }: { row: LapDelta["rows"][number]; largest: number; isBiggest: boolean }) {
  return (
    <li className={cn("grid grid-cols-[minmax(0,5rem)_minmax(0,1fr)_auto] items-center gap-x-2 rounded-sm px-1 py-0.5", isBiggest && "bg-app-surface-hover font-semibold")}>
      <span>
        {row.name}
        {isBiggest && <span className="block text-app-caption text-app-text-muted">{m.ai_widget_biggest_swing()}</span>}
      </span>
      {row.seconds === null ? (
        <span className="col-span-2 text-right text-app-text-muted">{m.race_plan_review_not_measured()}</span>
      ) : (
        <>
          <DeltaBar seconds={row.seconds} largest={largest} />
          <DeltaValue seconds={row.seconds} />
        </>
      )}
    </li>
  );
}

function headline({ rows, biggest, total }: LapDelta): string {
  const swing = biggest === null ? undefined : rows[biggest];
  return [
    swing && swing.seconds !== null ? m.ai_widget_biggest_swing_at({ name: swing.name, seconds: formatDelta(swing.seconds) }) : null,
    total === null ? null : m.ai_widget_delta_total({ seconds: formatDelta(total) }),
  ].filter((part) => part !== null).join(" · ");
}

function DeltaRows({ rows, biggest }: LapDelta) {
  const largest = Math.abs((biggest === null ? null : rows[biggest]?.seconds) ?? 0);
  return (
    <ul className="space-y-0.5">
      {rows.map((row, index) => <DeltaRow key={`${index}-${row.name}`} row={row} largest={largest} isBiggest={index === biggest} />)}
    </ul>
  );
}

export function LapDeltaCard({ delta }: { delta: LapDelta }) {
  const { subjectLap, referenceLap, rows, practice } = delta;
  return (
    <WidgetCard
      title={m.ai_widget_delta_title({
        subject: subjectLap === null ? m.compare_lap_a() : m.analyse_lap_short({ lap: subjectLap }),
        reference: referenceLap === null ? m.compare_lap_b() : m.analyse_lap_short({ lap: referenceLap }),
      })}
      subtitle={headline(delta)}
    >
      {practice && <p className="text-app-compact text-status-warning">{m.ai_widget_practice_note()}</p>}
      {rows.length > SCROLL_ABOVE_ROWS ? (
        <div role="region" aria-label={m.ai_widget_corner_list()} tabIndex={0} className="max-h-80 overflow-y-auto rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-app-accent">
          <DeltaRows {...delta} />
        </div>
      ) : (
        <DeltaRows {...delta} />
      )}
    </WidgetCard>
  );
}
