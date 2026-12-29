import type { LapRacingLineComparison, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { m } from "@raceiq/client-platform/messages";

type NonReadyRacingLine = Exclude<PersonalRacingLine, { status: "ready" }> | Exclude<LapRacingLineComparison, { status: "ready" }>;

export function racingLineStatusText(state: NonReadyRacingLine): string {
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
