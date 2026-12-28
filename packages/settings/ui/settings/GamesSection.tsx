import { m } from "@raceiq/client-platform/messages";
import { Switch } from "@raceiq/client-ui/switch";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { getAllGames } from "@raceiq/shared/games/registry";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { gameAdapters } from "@raceiq/game-catalogs/games/init";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { GameInstallLocation } from "./GameInstallLocations";
import { IRacingCapture } from "./IRacingCapture";
import { GT7PortSettings } from "./GT7PortSettings";
import { TireThresholdControls } from "./TireThresholdControls";
import { PitTimeFallbackControls } from "./PitTimeFallbackControls";

export function GamesSection() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const hiddenGames: string[] = displaySettings.hiddenGames ?? [];
  const games = gameAdapters(featureFlags().gt7);
  const visibleAdapters = new Set(getAllGames().map(game => game.id));

  function setVisible(gameId: string, visible: boolean) {
    const next = visible ? hiddenGames.filter((id) => id !== gameId) : [...hiddenGames, gameId];
    saveSettings.mutate({ hiddenGames: next });
  }

  return (
    <section>
      <h2 id="games-heading" className="text-lg font-semibold text-app-text mb-1">{m.label_games()}</h2>
      <p id="games-description" className="text-sm text-app-text-muted mb-4">{m.games_desc()}</p>
      <ul aria-labelledby="games-heading" aria-describedby="games-description" className="divide-y divide-app-border rounded-md border border-app-border">
        {games.map(({ id, displayName }) => {
          const gameId = GameIdSchema.parse(id);
          const labelId = `settings-game-${id}`;
          const heading = <h3 id={labelId} className="font-medium text-app-text">{displayName}</h3>;
          const toggle = visibleAdapters.has(id) && <Switch aria-labelledby={labelId} checked={!hiddenGames.includes(id)} onCheckedChange={(visible) => setVisible(id, visible)} />;
          return (
            <li key={id} className="px-5 py-3">
              <section aria-labelledby={labelId}>
                {id === "gt7" ? (
                  <div className="flex items-center justify-between gap-4">
                    {heading}
                    {toggle}
                  </div>
                ) : (
                  <GameInstallLocation gameId={gameId} name={displayName} heading={heading} toggle={toggle} />
                )}
                {id === "iracing" && <IRacingCapture />}
                {id === "gt7" && <GT7PortSettings />}
              </section>
            </li>
          );
        })}
      </ul>
      <div className="mt-6 space-y-3 border-t border-app-border pt-5">
        <h3 className="text-base font-semibold text-app-text">{m.threshold_games_title()}</h3>
        <TireThresholdControls />
        <div className="mt-4 flex max-w-xl items-start justify-between gap-3 rounded border border-app-border-input bg-app-surface p-3">
          <div className="min-w-0">
            <h3 id="auto-race-plan-label" className="text-sm font-semibold text-app-text">{m.auto_race_plan_label()}</h3>
            <p id="auto-race-plan-desc" className="mt-1 text-xs text-app-text-muted">{m.auto_race_plan_desc()}</p>
          </div>
          <Switch
            aria-labelledby="auto-race-plan-label"
            aria-describedby="auto-race-plan-desc"
            checked={displaySettings.autoRacePlanEnabled ?? true}
            disabled={saveSettings.isPending}
            onCheckedChange={(enabled) => saveSettings.mutate({ autoRacePlanEnabled: enabled })}
          />
        </div>
        <PitTimeFallbackControls />
      </div>
    </section>
  );
}
