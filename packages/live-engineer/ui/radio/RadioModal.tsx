import { tryGetGame } from "@raceiq/shared/games/registry";
import { FLAG_CALLOUT_GAMES, FLAG_SECTOR_GAMES, type FlagCalloutMode } from "@raceiq/shared/racing/flag-sector-scope";
import { RADIO_CALLOUT_GAMES, SPOTTER_GAMES, STATIONARY_CALLOUT_GAMES, radioCalloutsForGame, type RadioGameCallouts } from "@raceiq/shared/racing/radio-callouts";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { useEffect, useState } from "react";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { testRadioVolume } from "../rpc";

const clampVolume = (value: number) => Math.min(1, Math.max(0, value));

function RadioSwitch({ label, description, checked, onToggle }: { label: string; description: string; checked: boolean; onToggle: () => void }) {
  return <div className="flex items-center justify-between gap-4">
    <div><p className="font-medium">{label}</p><p className="text-xs text-app-text-muted">{description}</p></div>
    <button type="button" role="switch" aria-label={label} aria-checked={checked} onClick={onToggle} className={`rounded-full border px-3 py-1 text-xs ${checked ? "border-app-accent text-app-accent" : "border-app-border text-app-text-muted"}`}>{checked ? m.common_enabled() : m.common_disabled()}</button>
  </div>;
}

export function RadioModal() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [volume, setVolume] = useState(displaySettings.radioVolume);
  const [saveError, setSaveError] = useState(false);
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
  return <div className="space-y-4">
    <p className="text-sm text-app-text-muted">{m.settings_radio_desc()}</p>
    <RadioSwitch label={m.settings_radio_question_audio()} description={m.settings_radio_question_audio_desc()} checked={displaySettings.radioQuestionAudioEnabled} onToggle={() => save({ radioQuestionAudioEnabled: !displaySettings.radioQuestionAudioEnabled })} />
    <RadioSwitch label={m.settings_radio_static()} description={m.settings_radio_static_desc()} checked={displaySettings.radioStaticEnabled} onToggle={() => save({ radioStaticEnabled: !displaySettings.radioStaticEnabled })} />
    <div className="space-y-2">
      <label htmlFor="radio-volume" className="block font-medium">{m.settings_radio_volume()} — {Math.round(volume * 100)}%</label>
      <input id="radio-volume" type="range" min="0" max="100" step="1" value={Math.round(volume * 100)} onChange={(event) => setVolume(Number(event.target.value) / 100)} onPointerUp={commitVolume} onKeyUp={commitVolume} onBlur={commitVolume} className="w-full accent-app-accent" />
    </div>
    <Tabs defaultValue={RADIO_CALLOUT_GAMES[0]} className="flex flex-col gap-4">
      <TabsList variant="underline" aria-label={m.label_games()}>
        {RADIO_CALLOUT_GAMES.map((game) => <TabsTrigger key={game} value={game} variant="underline">{tryGetGame(game)?.shortName ?? game.toUpperCase()}</TabsTrigger>)}
      </TabsList>
      {RADIO_CALLOUT_GAMES.map((game) => {
        const callouts = radioCalloutsForGame(displaySettings, game);
        const toggle = (key: keyof RadioGameCallouts) => save({ radioGameCallouts: { ...displaySettings.radioGameCallouts, [game]: { ...displaySettings.radioGameCallouts[game], [key]: !callouts[key] } } });
        const id = `radio-flags-${game}`;
        const perSector = FLAG_SECTOR_GAMES.has(game);
        return <TabsContent key={game} value={game} className="space-y-4">
          {SPOTTER_GAMES.has(game) && <RadioSwitch label={m.settings_radio_spotter()} description={m.settings_radio_spotter_desc()} checked={callouts.spotter} onToggle={() => toggle("spotter")} />}
          <RadioSwitch label={m.settings_radio_race_engineer()} description={m.settings_radio_race_engineer_desc()} checked={callouts.raceEngineer} onToggle={() => toggle("raceEngineer")} />
          {STATIONARY_CALLOUT_GAMES.has(game) && <RadioSwitch label={m.settings_radio_stationary_callouts()} description={m.settings_radio_stationary_callouts_desc()} checked={callouts.stationaryCallouts} onToggle={() => toggle("stationaryCallouts")} />}
          {game === "ac-evo" && <RadioSwitch label={m.settings_radio_experiment_laps()} description={m.settings_radio_experiment_laps_desc()} checked={displaySettings.experimentLapCallouts} onToggle={() => save({ experimentLapCallouts: !displaySettings.experimentLapCallouts })} />}
          {FLAG_CALLOUT_GAMES.has(game) && <div className="flex items-center justify-between gap-4">
            <div><label htmlFor={id} className="block font-medium">{m.settings_radio_flags()}</label><p className="text-xs text-app-text-muted">{perSector ? m.settings_radio_flag_sectors_desc() : m.settings_radio_flags_desc()}</p></div>
            <SearchSelect id={id} ariaLabel={m.settings_radio_flags()} className="w-52 shrink-0" value={displaySettings.radioFlagCallouts[game] ?? "all"} options={perSector ? flagSectorOptions : flagSwitchOptions} onChange={(mode) => save({ radioFlagCallouts: { ...displaySettings.radioFlagCallouts, [game]: mode as FlagCalloutMode } })} />
          </div>}
        </TabsContent>;
      })}
    </Tabs>
    {saveError && <p role="alert" className="text-sm text-status-danger">{m.settings_radio_save_failed()}</p>}
  </div>;
}
