import { tryGetGame } from "@raceiq/shared/games/registry";
import { FLAG_CALLOUT_GAMES, FLAG_SECTOR_GAMES, type FlagCalloutMode } from "@raceiq/shared/racing/flag-sector-scope";
import { RADIO_CALLOUT_GAMES, SPOTTER_GAMES, STATIONARY_CALLOUT_GAMES, radioCalloutsForGame, type RadioGameCallouts } from "@raceiq/shared/racing/radio-callouts";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { useEffect, useState } from "react";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { NativeSelect } from "@raceiq/client-ui/native-select";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { testRadioVolume } from "../rpc";

const clampVolume = (value: number) => Math.min(1, Math.max(0, value));

function RadioSwitch({ id, label, description, checked, onChange }: { id: string; label: string; description: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <SettingRow id={id} label={label} help={description}>
    <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
  </SettingRow>;
}

export function RadioModal() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [volume, setVolume] = useState(displaySettings.radioVolume);
  const [saveError, setSaveError] = useState(false);
  const [game, setGame] = useState<(typeof RADIO_CALLOUT_GAMES)[number]>(RADIO_CALLOUT_GAMES[0]);
  useEffect(() => setVolume(displaySettings.radioVolume), [displaySettings.radioVolume]);
  const save = (patch: Partial<DisplaySettings>) => {
    setSaveError(false);
    saveSettings.mutate(patch, { onError: () => setSaveError(true) });
  };
  const commitVolume = () => {
    const next = clampVolume(volume);
    if (next === displaySettings.radioVolume) return;
    setSaveError(false);
    saveSettings.mutate({ radioVolume: next }, {
      onError: () => setSaveError(true),
      onSuccess: () => { void testRadioVolume(next).catch(() => setSaveError(true)); },
    });
  };
  const flagSectorOptions: { value: FlagCalloutMode; label: string }[] = [
    { value: "all", label: m.settings_radio_flag_sectors_all() },
    { value: "current-and-next", label: m.settings_radio_flag_sectors_next() },
    { value: "current", label: m.settings_radio_flag_sectors_current() },
    { value: "off", label: m.common_disabled() },
  ];
  const flagSwitchOptions: { value: FlagCalloutMode; label: string }[] = [
    { value: "all", label: m.common_enabled() },
    { value: "off", label: m.common_disabled() },
  ];
  const callouts = radioCalloutsForGame(displaySettings, game);
  const saveCallout = (key: keyof RadioGameCallouts, on: boolean) => save({ radioGameCallouts: { ...displaySettings.radioGameCallouts, [game]: { ...displaySettings.radioGameCallouts[game], [key]: on } } });
  const flagMode = displaySettings.radioFlagCallouts[game] ?? "all";
  const saveFlags = (mode: string) => save({ radioFlagCallouts: { ...displaySettings.radioFlagCallouts, [game]: mode as FlagCalloutMode } });
  return <div className="space-y-5">
    <p className="text-app-detail text-app-text-secondary">{m.settings_radio_desc()}</p>
    <RadioSwitch id="radio-static" label={m.settings_radio_static()} description={m.settings_radio_static_desc()} checked={displaySettings.radioStaticEnabled} onChange={(on) => save({ radioStaticEnabled: on })} />
    <SettingRow id="radio-volume" htmlFor="radio-volume" label={m.settings_radio_volume()}>
      <input id="radio-volume" type="range" min="0" max="100" step="1" value={Math.round(volume * 100)} onChange={(event) => setVolume(Number(event.target.value) / 100)} onPointerUp={commitVolume} onKeyUp={commitVolume} onBlur={commitVolume} className="w-44 accent-app-accent" />
      <span className="w-10 text-right text-app-detail tabular-nums text-app-text-secondary">{Math.round(volume * 100)}%</span>
    </SettingRow>
    <SettingRow id="radio-game" htmlFor="radio-game" label={m.threshold_game_label()}>
      <NativeSelect id="radio-game" value={game} onChange={(event) => setGame(event.target.value as typeof game)} className="w-65 max-w-full">
        {RADIO_CALLOUT_GAMES.map((option) => <option key={option} value={option}>{tryGetGame(option)?.displayName ?? option.toUpperCase()}</option>)}
      </NativeSelect>
    </SettingRow>
    {SPOTTER_GAMES.has(game) && <RadioSwitch id="radio-spotter" label={m.settings_radio_spotter()} description={m.settings_radio_spotter_desc()} checked={callouts.spotter} onChange={(on) => saveCallout("spotter", on)} />}
    <RadioSwitch id="radio-race-engineer" label={m.settings_radio_race_engineer()} description={m.settings_radio_race_engineer_desc()} checked={callouts.raceEngineer} onChange={(on) => saveCallout("raceEngineer", on)} />
    {STATIONARY_CALLOUT_GAMES.has(game) && <RadioSwitch id="radio-stationary-callouts" label={m.settings_radio_stationary_callouts()} description={m.settings_radio_stationary_callouts_desc()} checked={callouts.stationaryCallouts} onChange={(on) => saveCallout("stationaryCallouts", on)} />}
    {game === "ac-evo" && <RadioSwitch id="radio-experiment-laps" label={m.settings_radio_experiment_laps()} description={m.settings_radio_experiment_laps_desc()} checked={displaySettings.experimentLapCallouts} onChange={(on) => save({ experimentLapCallouts: on })} />}
    {FLAG_CALLOUT_GAMES.has(game) && (FLAG_SECTOR_GAMES.has(game)
      ? <SettingRow id="radio-flags" htmlFor="radio-flags" label={m.settings_radio_flags()} help={m.settings_radio_flag_sectors_desc()}>
        <SearchSelect id="radio-flags" ariaLabel={m.settings_radio_flags()} className="w-65 max-w-full" value={flagMode} options={flagSectorOptions} onChange={saveFlags} />
      </SettingRow>
      : <SettingRow id="radio-flags" label={m.settings_radio_flags()} help={m.settings_radio_flags_desc()}>
        <ToggleGroup03 variant="pills" ariaLabel={m.settings_radio_flags()} value={flagMode} options={flagSwitchOptions} onValueChange={saveFlags} />
      </SettingRow>)}
    {saveError && <p role="alert" className="text-app-detail text-status-danger">{m.settings_radio_save_failed()}</p>}
  </div>;
}
