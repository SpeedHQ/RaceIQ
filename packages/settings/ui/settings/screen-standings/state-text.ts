import { m } from "@raceiq/client-platform/messages";
import type { ScreenStandingsGame, ScreenStandingsState } from "@raceiq/shared/telemetry/live/screen-standings";

export function stateText(state: ScreenStandingsState | null, gameId: ScreenStandingsGame): string | null {
  switch (state) {
    case "needs-region": return m.settings_standings_state_needs_region();
    case "waiting-for-race": return m.settings_standings_state_waiting();
    case "practice": return m.settings_standings_state_practice();
    case "reading": return m.settings_standings_state_reading();
    case "unreadable": return gameId === "fm-2023" ? m.settings_standings_state_unreadable_forza() : m.settings_standings_state_unreadable_evo();
    case "unsupported": return m.settings_standings_state_unsupported();
    case "capture-failed": return m.settings_standings_state_capture_failed();
    case "window-not-found": return m.settings_standings_state_window_not_found();
    case "off":
    case null: return null;
  }
}
