import type { LapCornerComparison, LapRacingLineComparison, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { Info } from "lucide-react";
import { useMemo } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { useLapRacingLine, usePersonalRacingLine } from "@raceiq/client-platform/hooks/racing-line";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { Tooltip, TooltipContent, TooltipTrigger } from "@raceiq/client-ui/tooltip";
import { racingLineStatusText } from "@raceiq/client-platform/format/racing-line-status";
import { RacingLineError, RacingLineSkeleton } from "./racing-line-status";

type Tone = "loss" | "gain" | "neutral";

const TONE_CLASS: Record<Tone, string> = {
  loss: "text-status-warning",
  gain: "text-status-success",
  neutral: "text-app-text-muted",
};

const METRIC_GRID = "grid grid-cols-[minmax(0,1fr)_2.75rem_2.75rem_2.75rem] items-baseline gap-x-2";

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
    <div data-corner-metric={metric} className={`${METRIC_GRID} py-1 tabular-nums`}>
      <dt className="text-app-text-muted">{label}</dt>
      <dd className="text-right text-app-text-muted">{target ?? dash}</dd>
      <dd className="text-right font-medium">{yours ?? dash}</dd>
      <dd className={`text-right font-medium ${TONE_CLASS[tone]}`}>{delta ?? "—"}</dd>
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

function totalPotential(rows: ReturnType<typeof pairCorners>): number {
  return rows.reduce((total, { yours }) => (yours.timeDelta !== null && yours.timeDelta > 0 ? total + yours.timeDelta : total), 0);
}

const signed = (value: number) => `${value > 0 ? "+" : ""}${value}`;
const rounded = (value: number | null) => (value === null ? null : String(Math.round(value)));
const roundedDelta = (value: number | null) => (value === null ? null : signed(Math.round(value)));
const gForce = (value: number) => (value / 9.80665).toFixed(2);

type CornerTarget = Extract<PersonalRacingLine, { status: "ready" }>["corners"][number];

function CornerName({ name, onSeek }: { name: string; onSeek: (() => void) | undefined }) {
  return onSeek
    ? <button type="button" className="min-w-0 rounded text-left text-app-subtext font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent" onClick={(event) => { event.stopPropagation(); onSeek(); }}>{name}</button>
    : <span className="min-w-0 text-app-subtext font-semibold">{name}</span>;
}

function WheelsOffBadge() {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="cursor-help text-status-warning" />}>{m.racing_line_wheels_off()}</TooltipTrigger>
      <TooltipContent>{m.racing_line_wheels_off_hint()}</TooltipContent>
    </Tooltip>
  );
}

function PotentialBadge({ timeDelta }: { timeDelta: number }) {
  return (
    <span data-corner-potential className={`tabular-nums ${timeDelta > 0.005 ? TONE_CLASS.loss : TONE_CLASS.neutral}`}>
      {timeDelta > 0.005 ? m.racing_line_potential_gain({ seconds: timeDelta.toFixed(2) }) : m.racing_line_potential_none()}
    </span>
  );
}

function ConfidenceBadge({ confidence }: { confidence: NonNullable<CornerTarget["confidence"]> }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span
          data-corner-confidence={confidence}
          aria-label={confidence === "high" ? m.racing_line_confidence_high_hint() : m.racing_line_confidence_low_hint()}
          onClick={(event) => event.stopPropagation()}
          className={`cursor-help ${confidence === "high" ? "text-app-text-muted" : "text-status-warning"}`}
        />}
      >
        {confidence === "high" ? m.racing_line_confidence_high() : m.racing_line_confidence_low()}
      </TooltipTrigger>
      <TooltipContent>{confidence === "high" ? m.racing_line_confidence_high_hint() : m.racing_line_confidence_low_hint()}</TooltipContent>
    </Tooltip>
  );
}

function CornerTargetCard({ target, yours, units, segmentLabel, onSeekDistance }: {
  target: CornerTarget;
  yours: LapCornerComparison;
  units: ReturnType<typeof useUnits>;
  segmentLabel?: (segmentKey: string) => string | null;
  onSeekDistance?: (distance: number) => void;
}) {
  const name = (target.segmentKey ? segmentLabel?.(target.segmentKey) : null) ?? m.racing_line_corner_name({ index: target.index });
  const seek = onSeekDistance ? () => onSeekDistance(target.apexAt) : undefined;
  const speed = (value: number | null) => (value === null ? null : units.speed(value));
  return (
    <li data-corner-index={target.index}
      className={`px-3 py-3 ${seek ? "cursor-pointer transition-colors hover:bg-app-card-raised" : ""}`}
      onClick={seek}>
      <div className="mb-1.5">
        <CornerName name={name} onSeek={seek} />
        <div className="flex flex-wrap items-baseline gap-x-3">
          {yours.timeDelta !== null && <PotentialBadge timeDelta={yours.timeDelta} />}
          {target.confidence && <ConfidenceBadge confidence={target.confidence} />}
          {yours.wheelsOut >= 2 && <WheelsOffBadge />}
        </div>
      </div>
      <dl>
        <MetricRow metric="brake" label={m.racing_line_col_brake()} target={rounded(target.brakeAt)} yours={rounded(yours.brakeAt)} delta={roundedDelta(yours.brakeDelta)} tone={lossTone(yours.brakeDelta, true)} missingHint={m.racing_line_no_brake()} />
        <MetricRow metric="min-speed" label={`${m.racing_line_col_min_speed()} (${units.speedLabel})`} target={rounded(speed(target.apexSpeed))} yours={rounded(speed(yours.apexSpeed))} delta={roundedDelta(speed(yours.apexSpeedDelta))} tone={lossTone(yours.apexSpeedDelta, true)} missingHint={m.racing_line_no_apex_data()} />
        <MetricRow metric="full-throttle" label={m.racing_line_col_full_throttle()} target={rounded(target.fullThrottleAt)} yours={rounded(yours.fullThrottleAt)} delta={roundedDelta(yours.fullThrottleDelta)} tone={lossTone(yours.fullThrottleDelta, false)} missingHint={m.racing_line_no_full_throttle()} />
      </dl>
      <p data-corner-limits className="mt-1 flex flex-wrap items-baseline gap-x-3 tabular-nums text-app-text-muted">
        <span>{m.racing_line_col_limits()}</span>
        <span>{m.racing_line_grip_lateral()} <span className="font-medium text-app-text">{gForce(target.apexLateral)}</span></span>
        <span>{m.racing_line_grip_braking()} <span className="font-medium text-app-text">{gForce(target.entryBraking)}</span></span>
      </p>
    </li>
  );
}

function cornerTargetsStatus({ line, lap, failed }: { line: PersonalRacingLine | undefined; lap: LapRacingLineComparison | undefined; failed: boolean }) {
  if (failed) return <RacingLineError message={m.racing_line_error()} />;
  if (!line || !lap || line.status === "computing" || lap.status === "computing") return <RacingLineSkeleton label={m.racing_line_status_computing()} testId="corner-targets-computing" />;
  const blocked = line.status !== "ready" ? line : lap;
  if (blocked.status !== "ready") {
    return (
      <p data-testid="corner-targets-status" data-status={blocked.status} className="p-2 text-app-detail text-app-text-muted">
        {racingLineStatusText(blocked)}
      </p>
    );
  }
  return null;
}

export function CornerTargetsPanel({ gameId, lapId, trackId, carId, segmentLabel, onSeekDistance }: {
  gameId: GameId;
  lapId: number | undefined;
  trackId: string | undefined;
  carId: string | undefined;
  segmentLabel?: (segmentKey: string) => string | null;
  onSeekDistance?: (distance: number) => void;
}) {
  const units = useUnits(gameId);
  const personal = usePersonalRacingLine(gameId, trackId, carId);
  const line: PersonalRacingLine | undefined = personal.data;
  const lapQuery = useLapRacingLine(gameId, lapId, line?.status === "ready" ? line.basis.lapSetHash : undefined);
  const lap: LapRacingLineComparison | undefined = lapQuery.data;

  const rows = useMemo(() => pairCorners(line, lap), [line, lap]);
  const potentialTotal = useMemo(() => totalPotential(rows), [rows]);

  const status = cornerTargetsStatus({ line, lap, failed: (personal.isError && !line) || (lapQuery.isError && !lap) });
  if (status) return status;

  return (
    <div data-testid="corner-targets" className="flex w-full flex-col text-app-detail">
      <div data-testid="corner-targets-potential" className="flex items-center gap-1.5 px-3 py-1.5 text-app-text-secondary">
        <span>{m.racing_line_potential_total({ seconds: potentialTotal.toFixed(2) })}</span>
        <Tooltip>
          <TooltipTrigger render={<span className="cursor-help" aria-label={m.racing_line_potential_hint()} onClick={(event) => event.stopPropagation()} />}>
            <Info size={12} aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>{m.racing_line_potential_hint()}</TooltipContent>
        </Tooltip>
      </div>
      <div aria-hidden className={`${METRIC_GRID} sticky -top-2 z-10 border-b border-app-border bg-app-card px-3 py-1.5 text-app-label text-app-text-muted`}>
        <span />
        <span className="text-right">{m.racing_line_target()}</span>
        <span className="text-right">{m.racing_line_yours()}</span>
        <span className="text-right">Δ</span>
      </div>
      <ol className="divide-y divide-app-border">
        {rows.map(({ target, yours }) => <CornerTargetCard key={target.index} target={target} yours={yours} units={units} segmentLabel={segmentLabel} onSeekDistance={onSeekDistance} />)}
      </ol>
    </div>
  );
}
