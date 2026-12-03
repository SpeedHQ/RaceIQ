import { getAllGames } from "@raceiq/shared/games/registry";
import { gameAdaptersForFeatures } from "@raceiq/game-catalogs/games/init";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { Switch } from "@/components/ui/switch";
import { m } from "@/paraglide/messages";
import { useSaveSettings, useSettings } from "../../hooks/settings";
import { GameInstallLocation } from "./GameInstallLocations";
import { TireThresholdControls } from "./TireThresholdControls";

const games = gameAdaptersForFeatures({ f1Experiments: true, iracingAdapter: true, ams2Adapter: true });

export function GamesSection() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const hiddenGames: string[] = displaySettings.hiddenGames ?? [];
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
                <GameInstallLocation gameId={gameId} name={displayName} heading={heading} toggle={toggle} />
              </section>
            </li>
          );
        })}
      </ul>
      <div className="mt-6 space-y-3 border-t border-app-border pt-5">
        <h3 className="text-base font-semibold text-app-text">{m.threshold_games_title()}</h3>
        <TireThresholdControls />
      </div>
    </section>
  );
}
