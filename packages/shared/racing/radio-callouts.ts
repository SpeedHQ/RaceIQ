import type { GameId } from "../games/ids";

export const RADIO_CALLOUT_GAMES = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2"] as const satisfies readonly GameId[];
/** Games that report where nearby cars are; without that the spotter never speaks. */
export const SPOTTER_GAMES: ReadonlySet<GameId> = new Set<GameId>(["f1-2025", "acc", "ac-evo", "iracing", "lmu"]);
/** Games whose gap callouts stop with a stationary car; everywhere else the setting would do nothing. */
export const STATIONARY_CALLOUT_GAMES: ReadonlySet<GameId> = new Set<GameId>(["ac-evo"]);

export interface RadioGameCallouts {
  spotter?: boolean;
  raceEngineer?: boolean;
  stationaryCallouts?: boolean;
}

export interface RadioCalloutSettings {
  radioSpotterEnabled: boolean;
  radioRaceEngineerEnabled: boolean;
  radioStationaryCalloutsEnabled: boolean;
  radioGameCallouts: Partial<Record<GameId, RadioGameCallouts>>;
}

/** Per-game choice, or the app-wide value for a game the driver has not changed. */
export function radioCalloutsForGame(settings: RadioCalloutSettings, gameId: GameId): Required<RadioGameCallouts> {
  return {
    spotter: settings.radioSpotterEnabled,
    raceEngineer: settings.radioRaceEngineerEnabled,
    stationaryCallouts: settings.radioStationaryCalloutsEnabled,
    ...settings.radioGameCallouts[gameId],
  };
}

export function isRadioEnabledForAnyGame(settings: RadioCalloutSettings, callout?: "spotter" | "raceEngineer"): boolean {
  return RADIO_CALLOUT_GAMES.some((gameId) => {
    const callouts = radioCalloutsForGame(settings, gameId);
    const spotter = SPOTTER_GAMES.has(gameId) && callouts.spotter;
    if (callout === "spotter") return spotter;
    return callouts.raceEngineer || (!callout && spotter);
  });
}

interface RaceEngineerProviderSettings {
  raceEngineerProvider: string;
  chatProvider: string;
}

export function hasRaceEngineerProvider(settings: RaceEngineerProviderSettings): boolean {
  return settings.raceEngineerProvider !== "" || settings.chatProvider !== "";
}

interface RadioAudioSettings extends RadioCalloutSettings, RaceEngineerProviderSettings {
  radioQuestionAudioEnabled: boolean;
  radioVolume: number;
}

/** Audio may be needed for callouts or for answers to a driver's questions. */
export function isRadioAudioInUse(settings: RadioAudioSettings): boolean {
  return isRadioEnabledForAnyGame(settings) || (
    settings.radioQuestionAudioEnabled && settings.radioVolume > 0 && hasRaceEngineerProvider(settings)
  );
}
