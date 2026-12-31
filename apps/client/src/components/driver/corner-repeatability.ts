import * as m from "@raceiq/client-platform/messages";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import type { DriverCornerAnalysis, DriverCornerBuildStatus, DriverSpread } from "@raceiq/shared/racing/driver-profile/corners";
import { formatNumber } from "./format";

export interface CornerRepeatabilityState {
  status: DriverCornerBuildStatus | null;
  analysis: DriverCornerAnalysis | null;
  /** DuckDB cannot load on this computer. */
  unavailable: boolean;
  /** The last start was refused because a session is being recorded. */
  recording: boolean;
  starting: boolean;
  loadFailed: boolean;
  onStart: () => void;
  onRetry: () => void;
}

type CornerNotice = "unavailable" | "load-failed" | "loading" | "no-laps" | "building" | "failed" | "paused" | "waiting" | "no-track-data" | "too-few" | "ready";

const waitingSessions = ({ eligibleSessions, builtSessions }: DriverCornerBuildStatus) => Math.max(0, eligibleSessions - builtSessions);

function resultNotice(analysis: DriverCornerAnalysis | null): CornerNotice {
  if (!analysis) return "loading";
  if (analysis.turns.length > 0) return "ready";
  return analysis.coverage.eligibleLaps > 0 && analysis.coverage.measuredLaps === 0 ? "no-track-data" : "too-few";
}

function statusNotice(status: DriverCornerBuildStatus, state: CornerRepeatabilityState): CornerNotice {
  if (status.state === "building" || state.starting) return "building";
  if (status.eligibleSessions === 0) return "no-laps";
  if (status.state === "paused" || state.recording) return "paused";
  if (status.state === "failed") return "failed";
  return waitingSessions(status) > 0 ? "waiting" : resultNotice(state.analysis);
}

export interface CornerView {
  notice: CornerNotice;
  /** Results stay on screen while more sessions are analysed. */
  results: DriverCornerAnalysis | null;
  /** Sessions the button would analyse; null hides the button. */
  waiting: number | null;
}

/** Decides what the card shows for one server state. */
export function cornerView(state: CornerRepeatabilityState): CornerView {
  const { status, analysis, unavailable, loadFailed } = state;
  if (unavailable || status?.state === "unavailable") return { notice: "unavailable", results: null, waiting: null };
  const results = analysis && analysis.turns.length > 0 ? analysis : null;
  if (loadFailed) return { notice: "load-failed", results, waiting: null };
  if (!status) return { notice: "loading", results, waiting: null };
  const notice = statusNotice(status, state);
  const waiting = waitingSessions(status);
  return { notice, results, waiting: waiting > 0 && notice !== "failed" ? waiting : null };
}

type Units = ReturnType<typeof useUnits>;
const FEET_PER_METRE = 3.28084;

export interface CornerFormat {
  seconds: (value: number) => string;
  speed: (value: number) => string;
  speedChange: (value: number) => string;
  length: (value: number) => string;
  steering: (value: number) => string;
}

export function cornerFormat({ speed, speedLabel, unit }: Pick<Units, "speed" | "speedLabel" | "unit">): CornerFormat {
  return {
    seconds: (value) => `${formatNumber(value, 2)} s`,
    speed: (value) => `${formatNumber(speed(value))} ${speedLabel}`,
    speedChange: (value) => `${formatNumber(speed(value), 1)} ${speedLabel}`,
    length: (value) => (unit === "imperial" ? `${formatNumber(value * FEET_PER_METRE, 1)} ft` : `${formatNumber(value, 1)} m`),
    steering: (value) => m.driver_corners_steering_value({ percent: formatNumber(value * 100, 1) }),
  };
}

export const measured = (value: number | null, format: (value: number) => string) => (value === null ? m.driver_corners_not_measured() : format(value));

export function withPrevious({ current, previous }: DriverSpread, format: (value: number) => string): string {
  return previous === null ? measured(current, format) : `${measured(current, format)} (${m.driver_corners_previous({ value: format(previous) })})`;
}

/** Null without a trend, and for one too small to show. */
export function trendText(trend: number | null, format: CornerFormat): string | null {
  if (trend === null) return null;
  const value = format.speedChange(Math.abs(trend));
  if (value === format.speedChange(0)) return null;
  return trend > 0 ? m.driver_corners_trend_up({ value }) : m.driver_corners_trend_down({ value });
}
