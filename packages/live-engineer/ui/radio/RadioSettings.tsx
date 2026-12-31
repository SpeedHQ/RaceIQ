import { tryGetGame } from "@raceiq/shared/games/registry";
import { FLAG_CALLOUT_GAMES, FLAG_SECTOR_GAMES, type FlagCalloutMode } from "@raceiq/shared/racing/flag-sector-scope";
import { RADIO_CALLOUT_GAMES, SPOTTER_GAMES, STATIONARY_CALLOUT_GAMES, radioCalloutsForGame, type RadioGameCallouts } from "@raceiq/shared/racing/radio-callouts";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { useCallback, useEffect, useState } from "react";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { testRadioVolume } from "../rpc";

const clampVolume = (value: number) => Math.min(1, Math.max(0, value));

function RadioSwitch({ id, label, description, checked, onChange }: { id: string; label: string; description: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <SettingRow id={id} label={label} help={description}>
    <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
  </SettingRow>;
}

type CalloutGame = (typeof RADIO_CALLOUT_GAMES)[number];

function useRadioSave() {
  const saveSettings = useSaveSettings();
  const [saveError, setSaveError] = useState(false);
  const save = useCallback((patch: Partial<DisplaySettings>, onSuccess?: () => void) => {
    setSaveError(false);
    saveSettings.mutate(patch, { onError: () => setSaveError(true), onSuccess });
  }, [saveSettings]);
  return { save, saveError, setSaveError };
}

function SaveFailed() {
  return <p role="alert" className="text-app-detail text-status-danger">{m.settings_radio_save_failed()}</p>;
}

function GameCallouts({ game, settings, save }: { game: CalloutGame; settings: DisplaySettings; save: (patch: Partial<DisplaySettings>) => void }) {
  const callouts = radioCalloutsForGame(settings, game);
  const saveCallout = (key: keyof RadioGameCallouts, on: boolean) => save({ radioGameCallouts: { ...settings.radioGameCallouts, [game]: { ...settings.radioGameCallouts[game], [key]: on } } });
  const flagMode = settings.radioFlagCallouts[game] ?? "all";
  const saveFlags = (mode: string) => save({ radioFlagCallouts: { ...settings.radioFlagCallouts, [game]: mode as FlagCalloutMode } });
  const flagSectorOptions: { value: FlagCalloutMode; label: string }[] = [
    { value: "all", label: m.settings_radio_flag_sectors_all() },
    { value: "current-and-next", label: m.settings_radio_flag_sectors_next() },
    { value: "current", label: m.settings_radio_flag_sectors_current() },
    { value: "off", label: m.common_disabled() },
  ];
  return <>
    <RadioSwitch id="radio-race-engineer" label={m.settings_radio_race_engineer()} description={m.settings_radio_race_engineer_desc()} checked={callouts.raceEngineer} onChange={(on) => saveCallout("raceEngineer", on)} />
    {SPOTTER_GAMES.has(game) && <RadioSwitch id="radio-spotter" label={m.settings_radio_spotter()} description={m.settings_radio_spotter_desc()} checked={callouts.spotter} onChange={(on) => saveCallout("spotter", on)} />}
    {FLAG_CALLOUT_GAMES.has(game) && (FLAG_SECTOR_GAMES.has(game)
      ? <SettingRow id="radio-flags" htmlFor="radio-flags" label={m.settings_radio_flags()} help={m.settings_radio_flag_sectors_desc()}>
        <SearchSelect id="radio-flags" ariaLabel={m.settings_radio_flags()} className="w-65 max-w-full" value={flagMode} options={flagSectorOptions} onChange={saveFlags} />
      </SettingRow>
      : <RadioSwitch id="radio-flags" label={m.settings_radio_flags()} description={m.settings_radio_flags_desc()} checked={flagMode !== "off"} onChange={(on) => saveFlags(on ? "all" : "off")} />)}
    {STATIONARY_CALLOUT_GAMES.has(game) && <RadioSwitch id="radio-stationary-callouts" label={m.settings_radio_stationary_callouts()} description={m.settings_radio_stationary_callouts_desc()} checked={callouts.stationaryCallouts} onChange={(on) => saveCallout("stationaryCallouts", on)} />}
    {game === "ac-evo" && <RadioSwitch id="radio-experiment-laps" label={m.settings_radio_experiment_laps()} description={m.settings_radio_experiment_laps_desc()} checked={settings.experimentLapCallouts} onChange={(on) => save({ experimentLapCallouts: on })} />}
  </>;
}

function speaksIn(settings: DisplaySettings, game: CalloutGame): boolean {
  const callouts = radioCalloutsForGame(settings, game);
  return callouts.raceEngineer || (SPOTTER_GAMES.has(game) && callouts.spotter);
}

export function RadioGameSettings() {
  const { displaySettings } = useSettings();
  const { save, saveError } = useRadioSave();
  const [game, setGame] = useState<CalloutGame>(RADIO_CALLOUT_GAMES[0]);
  return <SettingGroup id="radio-game" title={m.settings_radio_by_game()}>
    <Tabs value={game} onValueChange={(value) => { const next = RADIO_CALLOUT_GAMES.find((option) => option === value); if (next) setGame(next); }} className="space-y-5">
      <TabsList variant="round" aria-label={m.settings_radio_by_game()}>
        {RADIO_CALLOUT_GAMES.map((option) => {
          const adapter = tryGetGame(option);
          return <TabsTrigger key={option} value={option} variant="round" title={adapter?.displayName} className="inline-flex items-center gap-1.5">
            {adapter?.shortName ?? option.toUpperCase()}
            {speaksIn(displaySettings, option) && <><span aria-hidden="true" className="size-1.5 rounded-full bg-app-accent" /><span className="sr-only">{m.common_enabled()}</span></>}
          </TabsTrigger>;
        })}
      </TabsList>
      <TabsContent value={game} className="space-y-5">
        <GameCallouts game={game} settings={displaySettings} save={save} />
      </TabsContent>
    </Tabs>
    {saveError && <SaveFailed />}
  </SettingGroup>;
}

export function RadioAudioSettings() {
  const { displaySettings } = useSettings();
  const { save, saveError, setSaveError } = useRadioSave();
  const [volume, setVolume] = useState(displaySettings.radioVolume);
  useEffect(() => setVolume(displaySettings.radioVolume), [displaySettings.radioVolume]);
  const commitVolume = () => {
    const next = clampVolume(volume);
    if (next === displaySettings.radioVolume) return;
    save({ radioVolume: next }, () => { void testRadioVolume(next).catch(() => setSaveError(true)); });
  };
  return <div className="space-y-5">
    <SettingRow id="radio-volume" htmlFor="radio-volume" label={m.settings_radio_volume()}>
      <input id="radio-volume" type="range" min="0" max="100" step="1" value={Math.round(volume * 100)} onChange={(event) => setVolume(Number(event.target.value) / 100)} onPointerUp={commitVolume} onKeyUp={commitVolume} onBlur={commitVolume} className="w-44 accent-app-accent" />
      <span className="w-10 text-right text-app-detail tabular-nums text-app-text-secondary">{Math.round(volume * 100)}%</span>
    </SettingRow>
    <RadioSwitch id="radio-static" label={m.settings_radio_static()} description={m.settings_radio_static_desc()} checked={displaySettings.radioStaticEnabled} onChange={(on) => save({ radioStaticEnabled: on })} />
    {saveError && <SaveFailed />}
  </div>;
}
