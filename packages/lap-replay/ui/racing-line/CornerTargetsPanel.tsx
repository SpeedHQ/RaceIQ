import type { LapCornerComparison, LapRacingLineComparison, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { useMemo } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { Tooltip, TooltipContent, TooltipTrigger, useMessages, useReplayHost } from "../host";
import { racingLineStatusText, RacingLineError, RacingLineSkeleton } from "./racing-line-status";

type Tone = "loss" | "gain" | "neutral";

const TONE_CLASS: Record<Tone, string> = { loss: "text-status-warning", gain: "text-status-success", neutral: "text-app-text-muted" };

function lossTone(value: number | null, lossWhenNegative: boolean): Tone {
  if (value === null || value === 0) return "neutral";
  return value < 0 === lossWhenNegative ? "loss" : "gain";
}

function MetricCell({ target, yours, delta, tone, missingHint }: { target: string | null; yours: string | null; delta: string | null; tone: Tone; missingHint: string }) {
  const dash = (
    <Tooltip>
      <TooltipTrigger render={<span className="cursor-help text-app-text-muted" aria-label={missingHint} />}>—</TooltipTrigger>
      <TooltipContent>{missingHint}</TooltipContent>
    </Tooltip>
  );
  return (
    <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums">
      <div className="flex items-baseline justify-end gap-3">
        <span className="text-app-text-muted">{target ?? dash}</span>
        <span>{yours ?? dash}</span>
        <span className={`min-w-12 text-right ${TONE_CLASS[tone]}`}>{delta ?? "—"}</span>
      </div>
    </td>
  );
}

function pairCorners(line: PersonalRacingLine | undefined, lap: LapRacingLineComparison | undefined) {
  if (line?.status !== "ready" || lap?.status !== "ready") return [];
  const byIndex = new Map<number, LapCornerComparison>(lap.corners.map((corner) => [corner.index, corner]));
  return line.corners.flatMap((target) => {
    const yours = byIndex.get(target.index);
    return yours ? [{ target, yours }] : [];
  });
}

export function CornerTargetsPanel({ gameId, lapId, trackId, carId, segmentLabel, onSeekDistance }: {
  gameId: GameId;
  lapId: number | undefined;
  trackId: string | undefined;
  carId: string | undefined;
  segmentLabel?: (segmentKey: string) => string | null;
  onSeekDistance?: (distance: number) => void;
}) {
  const m = useMessages();
  const host = useReplayHost();
  const units = host.useUnits(gameId);
  const personal = host.usePersonalRacingLine(gameId, trackId, carId);
  const line: PersonalRacingLine | undefined = personal.data;
  const lapQuery = host.useLapRacingLine(gameId, lapId, line?.status === "ready" ? line.basis.lapSetHash : undefined);
  const lap: LapRacingLineComparison | undefined = lapQuery.data;

  const rows = useMemo(() => pairCorners(line, lap), [line, lap]);

  if ((personal.isError && !line) || (lapQuery.isError && !lap)) return <RacingLineError message={m.racing_line_error()} />;
  if (!line || !lap || line.status === "computing" || lap.status === "computing") return <RacingLineSkeleton label={m.racing_line_status_computing()} testId="corner-targets-computing" />;
  const blocked = line.status !== "ready" ? line : lap;
  if (blocked.status !== "ready") {
    return (
      <p data-testid="corner-targets-status" data-status={blocked.status} className="p-2 text-xs text-app-text-muted">
        {racingLineStatusText(m, blocked)}
      </p>
    );
  }

  const signed = (value: number) => `${value > 0 ? "+" : ""}${value}`;
  const distance = (value: number | null) => (value === null ? null : String(Math.round(value)));
  const distanceDelta = (value: number | null) => (value === null ? null : signed(Math.round(value)));
  const speed = (value: number | null) => (value === null ? null : String(Math.round(units.speed(value))));
  const speedDelta = (value: number | null) => (value === null ? null : signed(Math.round(units.speed(value))));
  const gForce = (value: number) => (value / 9.80665).toFixed(2);

  return (
    <div className="min-h-0 w-full overflow-x-auto">
      <table data-testid="corner-targets" className="w-full min-w-[42rem] text-xs">
        <thead>
          <tr className="text-left font-medium">
            <th scope="col" className="px-2 py-1">{m.racing_line_col_corner()}</th>
            <th scope="col" className="px-2 py-1 text-right">{m.racing_line_col_brake()}</th>
            <th scope="col" className="px-2 py-1 text-right">{m.racing_line_col_min_speed()} ({units.speedLabel})</th>
            <th scope="col" className="px-2 py-1 text-right">{m.racing_line_col_full_throttle()}</th>
            <th scope="col" className="px-2 py-1 text-right">{m.racing_line_col_limits()}</th>
          </tr>
          <tr>
            <td />
            {[0, 1, 2].map((column) => (
              <th key={column} scope="col" className="px-2 py-1 text-right font-normal text-app-text-muted">
                {m.racing_line_target()} · {m.racing_line_yours()} · Δ
              </th>
            ))}
            <th scope="col" className="px-2 py-1 text-right font-normal text-app-text-muted">
              {m.racing_line_grip_lateral()} · {m.racing_line_grip_braking()}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ target, yours }) => {
            const name = (target.segmentKey ? segmentLabel?.(target.segmentKey) : null) ?? m.racing_line_corner_name({ index: target.index });
            return (
              <tr key={target.index} data-corner-index={target.index} className={`border-t border-app-border ${onSeekDistance ? "cursor-pointer hover:bg-app-surface-alt" : ""}`} onClick={onSeekDistance ? () => onSeekDistance(target.apexAt) : undefined}>
                <td className="whitespace-nowrap px-2 py-1">
                  <span className="flex items-center gap-2">
                    {onSeekDistance ? <button type="button" className="text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent" onClick={(event) => { event.stopPropagation(); onSeekDistance(target.apexAt); }}>{name}</button> : name}
                    {yours.wheelsOut >= 2 && (
                      <Tooltip>
                        <TooltipTrigger render={<span className="rounded border border-app-border px-1 text-status-warning" />}>{m.racing_line_wheels_off()}</TooltipTrigger>
                        <TooltipContent>{m.racing_line_wheels_off_hint()}</TooltipContent>
                      </Tooltip>
                    )}
                  </span>
                </td>
                <MetricCell target={distance(target.brakeAt)} yours={distance(yours.brakeAt)} delta={distanceDelta(yours.brakeDelta)} tone={lossTone(yours.brakeDelta, true)} missingHint={m.racing_line_no_brake()} />
                <MetricCell target={speed(target.apexSpeed)} yours={speed(yours.apexSpeed)} delta={speedDelta(yours.apexSpeedDelta)} tone={lossTone(yours.apexSpeedDelta, true)} missingHint={m.racing_line_no_apex_data()} />
                <MetricCell target={distance(target.fullThrottleAt)} yours={distance(yours.fullThrottleAt)} delta={distanceDelta(yours.fullThrottleDelta)} tone={lossTone(yours.fullThrottleDelta, false)} missingHint={m.racing_line_no_full_throttle()} />
                <td data-corner-limits className="whitespace-nowrap px-2 py-1 text-right tabular-nums">
                  {gForce(target.apexLateral)} · {gForce(target.entryBraking)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
