import { m } from "@raceiq/client-platform/messages";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { getAllGames } from "@raceiq/shared/games/registry";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { gameAdapters } from "@raceiq/game-catalogs/games/init";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { ScreenStandingsGameSchema } from "@raceiq/shared/telemetry/live/screen-standings";
import { GameInstallLocation } from "./GameInstallLocations";
import { IRacingCapture } from "./IRacingCapture";
import { TireThresholdControls } from "./TireThresholdControls";
import { PitTimeFallbackControls } from "./PitTimeFallbackControls";
import { ScreenStandingsControls } from "./screen-standings/ScreenStandingsControls";

export function GamesSection() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const hiddenGames: string[] = displaySettings.hiddenGames ?? [];
  const games = gameAdapters(featureFlags());
  const visibleAdapters = new Set(getAllGames().map(game => game.id));

  function setVisible(gameId: string, visible: boolean) {
    const next = visible ? hiddenGames.filter((id) => id !== gameId) : [...hiddenGames, gameId];
    saveSettings.mutate({ hiddenGames: next });
  }

  return (
    <div className="space-y-9">
      <div className="space-y-5">
        <p id="games-description" className="text-app-detail text-app-text-secondary">{m.games_desc()}</p>
        <ul aria-label={m.label_games()} aria-describedby="games-description" className="space-y-4">
          {games.map(({ id, displayName }) => {
            const toggle = visibleAdapters.has(id) && <Switch aria-label={displayName} checked={!hiddenGames.includes(id)} onCheckedChange={(visible) => setVisible(id, visible)} />;
            const standingsGame = ScreenStandingsGameSchema.safeParse(id);
            return (
              <li key={id}>
                <section aria-label={displayName}>
                  {id === "gt7"
                    ? <SettingRow id={`game-${id}`} label={displayName}>{toggle}</SettingRow>
                    : <GameInstallLocation gameId={GameIdSchema.parse(id)} name={displayName} toggle={toggle} />}
                  {standingsGame.success && <ScreenStandingsControls gameId={standingsGame.data} gameName={displayName} />}
                </section>
              </li>
            );
          })}
        </ul>
      </div>
      <IRacingCapture />
      <TireThresholdControls />
      <SettingRow id="auto-race-plan" label={m.auto_race_plan_label()} help={<span id="auto-race-plan-desc">{m.auto_race_plan_desc()}</span>}>
        <Switch
          aria-label={m.auto_race_plan_label()}
          aria-describedby="auto-race-plan-desc"
          checked={displaySettings.autoRacePlanEnabled ?? true}
          disabled={saveSettings.isPending}
          onCheckedChange={(enabled) => saveSettings.mutate({ autoRacePlanEnabled: enabled })}
        />
      </SettingRow>
      <PitTimeFallbackControls />
    </div>
  );
}
