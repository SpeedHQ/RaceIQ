import type { CornerTarget, LapCornerComparison } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { m } from "@raceiq/client-platform/messages";
import { CARD_CLASS } from "../debrief/shared";
import type { CornerAdvice } from "./coaching-model";
import { cornerReason, nextLapSteps, type SpeedUnits } from "./coaching-text";

interface AdviceProps { advice: CornerAdvice; lapLength: number; units: SpeedUnits }

interface CornerLap {
  id: number;
  lapNumber: number;
  /** The lap the advice is about. */
  coached: boolean;
  corner: LapCornerComparison | undefined;
}

/** The reason and the steps for one corner. */
export function CornerSteps({ advice, lapLength, units }: AdviceProps) {
  const steps = nextLapSteps(advice, lapLength, units);
  return (
    <div data-testid="coaching-advice" aria-live="polite">
      <h2 className="text-app-visualization-emphasis leading-tight font-semibold tracking-tight text-app-text">{advice.label}</h2>
      <p className="mt-2.5 text-[1.1875rem] leading-snug font-semibold tracking-tight text-app-text">{cornerReason(advice, lapLength)}</p>
      {steps.length > 0 && (
        <>
          <h3 className="mt-4 text-app-subtext font-medium text-app-text-muted">{m.coaching_next_lap()}</h3>
          <ol className="mt-1 divide-y divide-app-border">
            {steps.map(({ id, title, detail, right }) => (
              <li key={id} data-step={id} data-right={right ? "" : undefined} className="py-2.5">
                <div className={right ? "text-app-body font-medium text-app-text-muted" : "text-app-body font-semibold text-app-text"}>{title}</div>
                <div className={`text-app-subtext ${right ? "text-status-success" : "text-status-warning"}`}>{detail}</div>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

function LapTable({ target, laps, units }: { target: CornerTarget; laps: readonly CornerLap[]; units: SpeedUnits }) {
  const rows = [
    { label: m.racing_line_map_brake(), unit: "m", format: Math.round, target: target.brakeAt, of: (corner: LapCornerComparison) => corner.brakeAt },
    { label: m.coaching_slowest(), unit: units.speedLabel, format: (speed: number) => Math.round(units.speed(speed)), target: target.apexSpeed, of: (corner: LapCornerComparison) => corner.apexSpeed },
    { label: m.racing_line_map_full_throttle(), unit: "m", format: Math.round, target: target.fullThrottleAt, of: (corner: LapCornerComparison) => corner.fullThrottleAt },
  ];
  return (
    <section className="mt-4.5">
      <h3 id="coaching-last-laps" className="text-app-subtext font-medium text-app-text-muted">{m.coaching_last_two_laps()}</h3>
      <table aria-labelledby="coaching-last-laps" className="mt-1 w-full text-right text-app-subtext text-app-text-muted tabular-nums [&_td]:py-1.5 [&_th]:py-1.5 [&_th]:font-normal">
        <thead>
          <tr>
            <td />
            {laps.map((lap) => <th key={lap.id} scope="col">{m.racing_line_trend_lap({ lap: lap.lapNumber })}</th>)}
            <th scope="col">{m.racing_line_target()}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label}>
              <th scope="row" className="text-left">{row.label} <span className="text-app-detail">{row.unit}</span></th>
              {laps.map((lap) => {
                const value = lap.corner ? row.of(lap.corner) : null;
                return <td key={lap.id} className={lap.coached ? "font-semibold text-app-text" : undefined}>{value === null ? "–" : row.format(value)}</td>;
              })}
              <td>{row.format(row.target)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function CornerAdviceCard({ target, laps, ...props }: AdviceProps & { target: CornerTarget; laps: readonly CornerLap[] }) {
  return (
    <aside aria-label={m.coaching_corner_advice()} className={`${CARD_CLASS} px-4.5 py-5 @4xl/workspace:min-h-0 @4xl/workspace:overflow-y-auto @6xl/workspace:px-6`}>
      <CornerSteps {...props} />
      {laps.length === 2 && laps.some(({ corner }) => corner) && <LapTable target={target} laps={laps} units={props.units} />}
    </aside>
  );
}
