import { m } from "@raceiq/client-platform/messages";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { getAllGames } from "@raceiq/shared/games/registry";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { useState } from "react";
import { gameAdapters } from "@raceiq/game-catalogs/games/init";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { ScreenStandingsGameSchema } from "@raceiq/shared/telemetry/live/screen-standings";
import { GameInstallLocation } from "./GameInstallLocations";
import { IRacingCapture } from "./IRacingCapture";
import { TireThresholdControls } from "./TireThresholdControls";
import { PitTimeFallbackControls } from "./PitTimeFallbackControls";
import { ScreenStandingsControls } from "./screen-standings/ScreenStandingsControls";
import { settingRowId } from "./setting-focus";

export function GamesSection() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const hiddenGames: string[] = displaySettings.hiddenGames ?? [];
  const games = gameAdapters(featureFlags());
  const supportedGames = new Set(getAllGames().map(game => game.id));
  const [shown, setShown] = useState<string>(games[0]!.id);
  const { id, displayName } = games.find((game) => game.id === shown)!;
  const gameId = GameIdSchema.parse(id);
  const standingsGame = ScreenStandingsGameSchema.safeParse(id);
  const toggle = supportedGames.has(gameId) && <Switch aria-label={displayName} checked={!hiddenGames.includes(id)} onCheckedChange={(visible) => setVisible(id, visible)} />;

  function setVisible(gameId: string, visible: boolean) {
    const next = visible ? hiddenGames.filter((id) => id !== gameId) : [...hiddenGames, gameId];
    saveSettings.mutate({ hiddenGames: next });
  }

  return (
    <div className="space-y-9">
      <div className="space-y-5">
        <p className="text-app-detail text-app-text-secondary">{m.games_desc()}</p>
        <Tabs value={shown} onValueChange={setShown} className="space-y-5">
          <TabsList variant="round" aria-label={m.label_games()}>
            {games.map((game) => (
              // Settings search focuses the tab of the game it found.
              <TabsTrigger key={game.id} id={settingRowId(`game-${game.id}`)} value={game.id} variant="round" title={game.displayName} onFocus={() => setShown(game.id)} className="inline-flex items-center gap-1.5">
                {game.shortName}
                {supportedGames.has(game.id) && !hiddenGames.includes(game.id) && <><span aria-hidden="true" className="size-1.5 rounded-full bg-app-accent" /><span className="sr-only">{m.common_enabled()}</span></>}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent key={id} value={id} className="space-y-9">
            {gameId === "gt7"
              ? <SettingRow id="game-visible" label={displayName}>{toggle}</SettingRow>
              : <GameInstallLocation gameId={gameId} name={displayName} toggle={toggle} />}
            {standingsGame.success && <ScreenStandingsControls gameId={standingsGame.data} gameName={displayName} />}
            {gameId === "iracing" && <IRacingCapture />}
            {supportedGames.has(gameId) && <TireThresholdControls gameId={gameId} />}
          </TabsContent>
        </Tabs>
      </div>
      {featureFlags().racePlanner && (
        <SettingRow id="auto-race-plan" label={m.auto_race_plan_label()} help={<span id="auto-race-plan-desc">{m.auto_race_plan_desc()}</span>}>
          <Switch
            aria-label={m.auto_race_plan_label()}
            aria-describedby="auto-race-plan-desc"
            checked={displaySettings.autoRacePlanEnabled ?? true}
            disabled={saveSettings.isPending}
            onCheckedChange={(enabled) => saveSettings.mutate({ autoRacePlanEnabled: enabled })}
          />
        </SettingRow>
      )}
      <PitTimeFallbackControls />
    </div>
  );
}
