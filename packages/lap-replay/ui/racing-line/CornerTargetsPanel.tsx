import type { LapCornerComparison, LapRacingLineComparison, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { Info } from "lucide-react";
import { useMemo } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { Tooltip, TooltipContent, TooltipTrigger, useMessages, useReplayHost } from "../host";
import { racingLineStatusText, RacingLineError, RacingLineSkeleton } from "./racing-line-status";

type Tone = "loss" | "gain" | "neutral";

const TONE_CLASS: Record<Tone, string> = {
  loss: "bg-status-warning/10 text-status-warning",
  gain: "bg-status-success/10 text-status-success",
  neutral: "text-app-text-muted",
};

const METRIC_GRID = "grid grid-cols-[minmax(0,1fr)_4rem_4rem_4.5rem] items-baseline gap-x-2";

function lossTone(value: number | null, lossWhenNegative: boolean): Tone {
  if (value === null || value === 0) return "neutral";
  return value < 0 === lossWhenNegative ? "loss" : "gain";
}

function MetricRow({ metric, label, target, yours, delta, tone, missingHint }: { metric: string; label: string; target: string | null; yours: string | null; delta: string | null; tone: Tone; missingHint: string }) {
  const dash = (
    <Tooltip>
      <TooltipTrigger render={<span className="cursor-help text-app-text-muted" aria-label={missingHint} />}>—</TooltipTrigger>
      <TooltipContent>{missingHint}</TooltipContent>
    </Tooltip>
  );
  return (
    <div data-corner-metric={metric} className={`${METRIC_GRID} py-0.5 tabular-nums`}>
      <dt className="truncate text-app-text-muted">{label}</dt>
      <dd className="text-right text-app-text-muted">{target ?? dash}</dd>
      <dd className="text-right font-medium">{yours ?? dash}</dd>
      <dd className="text-right">
        <span className={`inline-block min-w-12 rounded px-1.5 text-right ${TONE_CLASS[tone]}`}>{delta ?? "—"}</span>
      </dd>
    </div>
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
  const potentialTotal = useMemo(
    () => rows.reduce((total, { yours }) => (yours.timeDelta !== null && yours.timeDelta > 0 ? total + yours.timeDelta : total), 0),
    [rows],
  );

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
    <div data-testid="corner-targets" className="flex w-full flex-col gap-2 text-xs">
      <div aria-hidden className={`${METRIC_GRID} sticky top-0 z-10 bg-app-surface px-3 py-1 text-[11px] uppercase tracking-wide text-app-text-muted`}>
        <span />
        <span className="text-right">{m.racing_line_target()}</span>
        <span className="text-right">{m.racing_line_yours()}</span>
        <span className="text-right">Δ</span>
      </div>
      <div data-testid="corner-targets-potential" className="flex items-center gap-1 px-3 text-[11px] text-app-text-muted">
        <span>{m.racing_line_potential_total({ seconds: potentialTotal.toFixed(2) })}</span>
        <Tooltip>
          <TooltipTrigger render={<span className="cursor-help" aria-label={m.racing_line_potential_hint()} onClick={(event) => event.stopPropagation()} />}>
            <Info size={12} aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>{m.racing_line_potential_hint()}</TooltipContent>
        </Tooltip>
      </div>
      <ol className="flex flex-col gap-2">
        {rows.map(({ target, yours }) => {
          const name = (target.segmentKey ? segmentLabel?.(target.segmentKey) : null) ?? m.racing_line_corner_name({ index: target.index });
          return (
            <li key={target.index} data-corner-index={target.index}
              className={`rounded-md border border-app-border bg-app-surface px-3 py-2 ${onSeekDistance ? "cursor-pointer transition-colors hover:border-app-accent/60 hover:bg-app-surface-alt" : ""}`}
              onClick={onSeekDistance ? () => onSeekDistance(target.apexAt) : undefined}>
              <div className="mb-1.5 flex items-center gap-2">
                {onSeekDistance
                  ? <button type="button" className="min-w-0 truncate text-left text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent" onClick={(event) => { event.stopPropagation(); onSeekDistance(target.apexAt); }}>{name}</button>
                  : <span className="min-w-0 truncate text-sm font-semibold">{name}</span>}
                {yours.wheelsOut >= 2 && (
                  <Tooltip>
                    <TooltipTrigger render={<span className="shrink-0 rounded border border-status-warning/40 px-1 text-[11px] text-status-warning" />}>{m.racing_line_wheels_off()}</TooltipTrigger>
                    <TooltipContent>{m.racing_line_wheels_off_hint()}</TooltipContent>
                  </Tooltip>
                )}
                <span className="ml-auto flex shrink-0 items-center gap-2">
                  {yours.timeDelta !== null && (
                    <span data-corner-potential className={`rounded px-1.5 text-[11px] tabular-nums ${yours.timeDelta > 0.005 ? TONE_CLASS.loss : TONE_CLASS.neutral}`}>
                      {yours.timeDelta > 0.005 ? m.racing_line_potential_gain({ seconds: yours.timeDelta.toFixed(2) }) : m.racing_line_potential_none()}
                    </span>
                  )}
                  {target.confidence && (
                    <Tooltip>
                      <TooltipTrigger
                        render={<span
                          data-corner-confidence={target.confidence}
                          aria-label={target.confidence === "high" ? m.racing_line_confidence_high_hint() : m.racing_line_confidence_low_hint()}
                          onClick={(event) => event.stopPropagation()}
                          className={`shrink-0 cursor-help rounded border px-1 text-[11px] ${target.confidence === "high" ? "border-app-border text-app-text-muted" : "border-status-warning/40 text-status-warning"}`}
                        />}
                      >
                        {target.confidence === "high" ? m.racing_line_confidence_high() : m.racing_line_confidence_low()}
                      </TooltipTrigger>
                      <TooltipContent>{target.confidence === "high" ? m.racing_line_confidence_high_hint() : m.racing_line_confidence_low_hint()}</TooltipContent>
                    </Tooltip>
                  )}
                </span>
              </div>
              <dl>
                <MetricRow metric="brake" label={m.racing_line_col_brake()} target={distance(target.brakeAt)} yours={distance(yours.brakeAt)} delta={distanceDelta(yours.brakeDelta)} tone={lossTone(yours.brakeDelta, true)} missingHint={m.racing_line_no_brake()} />
                <MetricRow metric="min-speed" label={`${m.racing_line_col_min_speed()} (${units.speedLabel})`} target={speed(target.apexSpeed)} yours={speed(yours.apexSpeed)} delta={speedDelta(yours.apexSpeedDelta)} tone={lossTone(yours.apexSpeedDelta, true)} missingHint={m.racing_line_no_apex_data()} />
                <MetricRow metric="full-throttle" label={m.racing_line_col_full_throttle()} target={distance(target.fullThrottleAt)} yours={distance(yours.fullThrottleAt)} delta={distanceDelta(yours.fullThrottleDelta)} tone={lossTone(yours.fullThrottleDelta, false)} missingHint={m.racing_line_no_full_throttle()} />
              </dl>
              <p data-corner-limits className="mt-1.5 flex flex-wrap items-baseline gap-x-3 border-t border-app-border pt-1.5 tabular-nums text-app-text-muted">
                <span>{m.racing_line_col_limits()}</span>
                <span>{m.racing_line_grip_lateral()} <span className="font-medium text-app-text">{gForce(target.apexLateral)}</span></span>
                <span>{m.racing_line_grip_braking()} <span className="font-medium text-app-text">{gForce(target.entryBraking)}</span></span>
              </p>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
