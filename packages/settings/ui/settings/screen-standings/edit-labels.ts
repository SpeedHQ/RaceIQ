import { m } from "@raceiq/client-platform/messages";
import type { ScreenStandingsEditLabels, ScreenStandingsGame } from "@raceiq/shared/telemetry/live/screen-standings";

export function editLabels(gameId: ScreenStandingsGame): ScreenStandingsEditLabels {
  return {
    help: gameId === "fm-2023" ? m.settings_standings_edit_help_forza() : m.settings_standings_edit_help_evo(),
    test: m.settings_standings_test(),
    testing: m.settings_standings_testing(),
    testEmpty: m.settings_standings_test_empty(),
    testError: m.settings_standings_test_error(),
    reset: m.settings_standings_reset(),
    cancel: m.common_cancel(),
    save: m.common_save(),
    saveError: m.settings_standings_save_error(),
  };
}
