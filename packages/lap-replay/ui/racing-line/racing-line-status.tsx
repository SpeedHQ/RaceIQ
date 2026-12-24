import type { LapRacingLineComparison, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { ReplayMessages } from "@raceiq/lap-replay-contracts";

type NonReadyRacingLine = Exclude<PersonalRacingLine, { status: "ready" }> | Exclude<LapRacingLineComparison, { status: "ready" }>;

export function racingLineStatusText(m: ReplayMessages, state: NonReadyRacingLine): string {
  if (state.status === "computing") return m.racing_line_status_computing();
  if (state.status === "unavailable") {
    switch (state.reason) {
      case "unsupported-game":
        return m.racing_line_status_unsupported_game();
      case "no-track-boundaries":
        return m.racing_line_status_no_track_boundaries();
      case "coordinate-mismatch":
        return m.racing_line_status_coordinate_mismatch();
    }
  }
  if (state.status === "insufficient-data" && state.reason === "too-few-laps") return m.racing_line_status_too_few_laps();
  return m.racing_line_status_insufficient_data();
}

export function RacingLineSkeleton({ label, testId }: { label: string; testId?: string }) {
  return (
    <div data-testid={testId} className="flex flex-col gap-2 p-2" role="status" aria-label={label}>
      <span className="text-xs text-app-text-muted">{label}</span>
      <div className="h-5 w-full animate-pulse rounded bg-app-surface-alt" />
      <div className="h-5 w-4/5 animate-pulse rounded bg-app-surface-alt" />
      <div className="h-5 w-3/5 animate-pulse rounded bg-app-surface-alt" />
    </div>
  );
}

export function RacingLineError({ message }: { message: string }) {
  return (
    <p data-testid="racing-line-error" role="alert" className="p-2 text-xs text-status-warning">
      {message}
    </p>
  );
}
