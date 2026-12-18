import { Switch, useSaveSettings, useSettings } from "../bindings";
import { useSettingsHost } from "../host";
import { getAllGames } from "@raceiq/shared/games/registry";
import { featureFlags } from "@raceiq/runtime-config/feature-flags";
import { gameAdapters } from "@raceiq/game-catalogs/games/init";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { GameInstallLocation } from "./GameInstallLocations";
import { IRacingCapture } from "./IRacingCapture";

export function GamesSection() {
  const { m } = useSettingsHost();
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
              </section>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
