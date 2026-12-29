import { MoveHorizontalIcon, MoveLeftIcon, MoveRightIcon } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import type { ToolWidgetData } from "@raceiq/shared/integrations/ai/tool-widgets";
import { WidgetCard } from "./widget-card";
import { formatMetres, formatSeconds } from "./widget-format";

type CornerRow = ToolWidgetData<"select_corner_action">[number];
type Instruction = NonNullable<CornerRow["instruction"]>;
type BrakeInstruction = Extract<Instruction, { measurement: "first-brake-application" }>;
type LineInstruction = Extract<Instruction, { measurement: "driven-line-offset" }>;

const PHASE = { entry: m.spectate_analytics_entry, apex: m.spectate_analytics_apex, exit: m.spectate_analytics_exit };

function BrakePoint({ label, distance, target }: { label: string; distance: number; target: boolean }) {
  return (
    <span data-brake-point={target ? "try" : "driven"} className="flex flex-col items-center text-center">
      <span className={target ? "font-semibold text-app-accent" : "text-app-text-muted"}>{label}</span>
      <span aria-hidden="true" className={target ? "h-4 w-1 rounded-full bg-app-accent" : "h-4 w-1 rounded-full bg-app-text-muted"} />
      <span className="text-app-caption text-app-text-muted tabular-nums">{formatMetres(distance)}</span>
    </span>
  );
}

function BrakeStrip({ targetLapDistanceM, testBrakeOnDistanceM, directionToTryOnTarget, metres }: BrakeInstruction) {
  const driven = <BrakePoint label={m.ai_widget_brake_you()} distance={targetLapDistanceM} target={false} />;
  const suggested = <BrakePoint label={m.ai_widget_brake_try()} distance={testBrakeOnDistanceM} target />;
  const tryIsFirst = testBrakeOnDistanceM < targetLapDistanceM;
  const Arrow = tryIsFirst ? MoveLeftIcon : MoveRightIcon;
  const distance = formatMetres(metres);
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        {tryIsFirst ? suggested : driven}
        <span className="flex min-w-0 flex-1 flex-col items-center border-b border-dashed border-app-border text-center font-semibold">
          {directionToTryOnTarget === "earlier" ? m.ai_widget_brake_earlier({ distance }) : m.ai_widget_brake_later({ distance })}
          <Arrow aria-hidden="true" className="size-4 text-app-accent" />
        </span>
        {tryIsFirst ? driven : suggested}
      </div>
      <p className="text-app-caption text-app-text-muted">{m.ai_widget_schematic()}</p>
    </div>
  );
}

function LineChange({ phase, directionToTryOnTarget, metres }: LineInstruction) {
  const distance = formatMetres(metres);
  return (
    <p className="flex items-center gap-2 font-semibold">
      <MoveHorizontalIcon aria-hidden="true" className="size-4 shrink-0 text-app-accent" />
      <span>{PHASE[phase]()} · {directionToTryOnTarget === "wider" ? m.ai_widget_line_wider({ distance }) : m.ai_widget_line_tighter({ distance })}</span>
    </p>
  );
}

function SegmentTime({ lap, seconds }: { lap: number; seconds: number | null }) {
  return (
    <div className="flex gap-1">
      <dt className="text-app-text-muted">{m.analyse_lap_short({ lap })}</dt>
      <dd className="tabular-nums">{seconds === null ? m.race_plan_review_not_measured() : `${formatSeconds(seconds)} s`}</dd>
    </div>
  );
}

function CornerAction({ row, instruction }: { row: CornerRow; instruction: Instruction }) {
  return (
    <li className="space-y-1.5">
      <h5 className="font-semibold">{row.name}</h5>
      {instruction.measurement === "first-brake-application" ? <BrakeStrip {...instruction} /> : <LineChange {...instruction} />}
      <dl className="flex flex-wrap gap-x-3 text-app-compact">
        <SegmentTime lap={instruction.targetLap} seconds={row.targetSeconds} />
        <SegmentTime lap={instruction.referenceLap} seconds={row.referenceSeconds} />
      </dl>
      {row.quickerBySeconds !== null && <p className="text-app-compact text-app-text-muted">{m.ai_widget_corner_gap({ seconds: formatSeconds(row.quickerBySeconds) })}</p>}
    </li>
  );
}

export function CornerActionCard({ rows }: { rows: CornerRow[] }) {
  const unchanged = rows.filter(({ instruction }) => instruction === null).map(({ name }) => name);
  return (
    <WidgetCard title={m.ai_widget_corner_action_title()}>
      <ul className="space-y-3">
        {rows.map((row, index) => row.instruction && <CornerAction key={`${index}-${row.name}`} row={row} instruction={row.instruction} />)}
      </ul>
      {unchanged.length > 0 && <p className="text-app-compact text-app-text-muted">{m.ai_widget_no_measured_change({ corners: unchanged.join(", ") })}</p>}
    </WidgetCard>
  );
}
