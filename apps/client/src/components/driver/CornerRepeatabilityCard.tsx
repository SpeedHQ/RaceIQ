import * as m from "@raceiq/client-platform/messages";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { Button } from "@raceiq/client-ui/button";
import type { DriverCornerAnalysis, DriverSpread, DriverTurn } from "@raceiq/shared/racing/driver-profile/corners";
import { cornerFormat, cornerView, measured, trendText, withPrevious, type CornerFormat, type CornerRepeatabilityState, type CornerView } from "./corner-repeatability";
import { formatNumber } from "./format";
import { DetailsPanel } from "./DetailsPanel";
import { SectionError } from "./SectionError";

const NOTICE_TEXT: Partial<Record<CornerView["notice"], () => string>> = {
  unavailable: m.driver_corners_unavailable,
  loading: m.common_loading,
  "no-laps": m.driver_corners_no_laps,
  paused: m.driver_corners_paused,
  "no-track-data": m.driver_corners_no_track_data,
  "too-few": m.driver_corners_too_few,
};

function SummaryLine({ label, spread, format }: { label: string; spread: DriverSpread; format: (value: number) => string }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-3">
      <dt className="text-app-text-muted">{label}</dt>
      <dd className="text-app-text">{withPrevious(spread, format)}</dd>
    </div>
  );
}

function Turn({ turn, format }: { turn: DriverTurn; format: CornerFormat }) {
  const trend = trendText(turn.minSpeedTrendMpsPer30d, format);
  return (
    <li className="min-w-0 space-y-1 break-words">
      <h4 className="text-app-subtext font-medium text-app-text">{m.driver_corners_turn({ track: turn.trackName, turn: turn.cornerLabel })}</h4>
      <p>{m.driver_corners_turn_evidence({ car: turn.carName, passes: formatNumber(turn.passes), sessions: formatNumber(turn.sessions) })}</p>
      <p className="text-app-text">{m.driver_corners_turn_time_spread({ value: withPrevious(turn.timeSpreadS, format.seconds) })}</p>
      <p>{m.driver_corners_min_speed({ speed: measured(turn.minSpeedMps.current, format.speed), spread: measured(turn.minSpeedSpreadMps.current, format.speedChange) })}</p>
      <p>{m.driver_corners_brake_release({ value: measured(turn.brakeReleaseSpreadM.current, format.length) })}</p>
      <p>{m.driver_corners_throttle_pickup({ value: measured(turn.throttlePickupSpreadM.current, format.length) })}</p>
      {trend && <p>{trend}</p>}
    </li>
  );
}

function Results({ analysis, format }: { analysis: DriverCornerAnalysis; format: CornerFormat }) {
  const { summary, turns } = analysis;
  return (
    <>
      <dl className="mt-4 max-w-md space-y-1 text-app-subtext">
        <SummaryLine label={m.driver_corners_time_spread()} spread={summary.timeSpreadS} format={format.seconds} />
        <SummaryLine label={m.driver_corners_throttle_ramp()} spread={summary.throttleRampS} format={format.seconds} />
        <SummaryLine label={m.driver_corners_steering()} spread={summary.steeringSpreadPerS} format={format.steering} />
      </dl>
      <ol className="mt-4 grid gap-4 text-app-detail text-app-text-muted sm:grid-cols-2">
        {turns.map((turn) => (
          <Turn key={JSON.stringify([turn.carId, turn.trackId, turn.cornerIndex])} turn={turn} format={format} />
        ))}
      </ol>
    </>
  );
}

function CornerError({ notice, failed, onStart, onRetry }: { notice: CornerView["notice"]; failed: number } & Pick<CornerRepeatabilityState, "onStart" | "onRetry">) {
  if (notice === "load-failed") return <SectionError message={m.driver_corners_load_failed()} onRetry={onRetry} />;
  if (notice !== "failed") return null;
  return <SectionError message={failed === 1 ? m.driver_corners_failed_one() : m.driver_corners_failed_other({ count: formatNumber(failed) })} onRetry={onStart} />;
}

export function CornerRepeatabilityCard({ corners }: { corners: CornerRepeatabilityState }) {
  const format = cornerFormat(useUnits(corners.analysis?.gameId));
  const { notice, results, waiting } = cornerView(corners);
  const { status, onStart, onRetry } = corners;
  const text = NOTICE_TEXT[notice]?.();
  const coverage = corners.analysis?.coverage;
  const showCoverage = coverage && coverage.eligibleLaps > 0 && notice !== "unavailable";
  return (
    <DetailsPanel
      title={m.driver_corners_title()}
      aside={showCoverage && <span className="text-app-detail text-app-text-muted">{m.driver_corners_coverage({ measured: formatNumber(coverage.measuredLaps), eligible: formatNumber(coverage.eligibleLaps) })}</span>}
    >
      <p className="mt-1 text-app-detail text-app-text-muted">{m.driver_corners_intro()}</p>
      <div className="mt-3 flex flex-col items-start gap-2 text-app-subtext text-app-text empty:hidden">
        {text && <p>{text}</p>}
        <CornerError notice={notice} failed={status?.run.failed ?? 0} onStart={onStart} onRetry={onRetry} />
        {waiting !== null && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button type="button" variant="app-outline" size="app-sm" className="data-disabled:opacity-50" onClick={onStart} disabled={notice === "building"} focusableWhenDisabled>
              {waiting === 1 ? m.driver_corners_analyse_one() : m.driver_corners_analyse_other({ count: formatNumber(waiting) })}
            </Button>
            <span className="text-app-detail text-app-text-muted">{m.driver_corners_cost()}</span>
          </div>
        )}
      </div>
      <p role="status" aria-live="polite" className="mt-2 text-app-detail text-app-text-muted empty:mt-0">
        {status?.state === "building" ? m.driver_corners_progress({ done: formatNumber(status.run.done), total: formatNumber(status.run.total) }) : ""}
      </p>
      {results && <Results analysis={results} format={format} />}
    </DetailsPanel>
  );
}
