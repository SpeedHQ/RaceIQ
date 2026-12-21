import type { LiveEngineerSettingsPatch } from "../../contracts/ui-host";
import { useEffect, useState } from "react";
import { useMessages, useSaveSettings, useSettings } from "../bindings";
import { useLiveEngineerHost } from "../host";

const clampVolume = (value: number) => Math.min(1, Math.max(0, value));

export function RadioModal() {
  const m = useMessages();
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [volume, setVolume] = useState(displaySettings.radioVolume);
  const [beepVolume, setBeepVolume] = useState(displaySettings.radioProximityBeepVolume);
  const [saveError, setSaveError] = useState(false);
  useEffect(() => setVolume(displaySettings.radioVolume), [displaySettings.radioVolume]);
  useEffect(() => setBeepVolume(displaySettings.radioProximityBeepVolume), [displaySettings.radioProximityBeepVolume]);
  const save = (patch: LiveEngineerSettingsPatch) => {
    setSaveError(false);
    saveSettings.mutate(patch, { onError: () => setSaveError(true) });
  };
  const toggle = (key: "radioSpotterEnabled" | "radioRaceEngineerEnabled" | "radioStaticEnabled" | "radioProximityBeepEnabled" | "radioStationaryCalloutsEnabled") => save({ [key]: !displaySettings[key] });
  const { testRadioVolume } = useLiveEngineerHost();
  const commitVolume = () => {
    const next = clampVolume(volume);
    if (next === displaySettings.radioVolume) return;
    setSaveError(false);
    saveSettings.mutate({ radioVolume: next }, {
      onError: () => setSaveError(true),
      onSuccess: () => { void testRadioVolume(next).catch(() => setSaveError(true)); },
    });
  };
  const commitBeepVolume = () => {
    const next = clampVolume(beepVolume);
    if (next !== displaySettings.radioProximityBeepVolume) save({ radioProximityBeepVolume: next });
  };
  const switches = [
    ["radioSpotterEnabled", m.settings_radio_spotter(), m.settings_radio_spotter_desc()],
    ["radioRaceEngineerEnabled", m.settings_radio_race_engineer(), m.settings_radio_race_engineer_desc()],
    ["radioStationaryCalloutsEnabled", m.settings_radio_stationary_callouts(), m.settings_radio_stationary_callouts_desc()],
    ["radioStaticEnabled", m.settings_radio_static(), m.settings_radio_static_desc()],
    ["radioProximityBeepEnabled", m.settings_radio_proximity_beep(), m.settings_radio_proximity_beep_desc()],
  ] as const;
  return <div className="space-y-4">
    <p className="text-sm text-app-text-muted">{m.settings_radio_desc()}</p>
    {switches.map(([key, label, description]) => <div key={key} className="flex items-center justify-between gap-4">
      <div><p className="font-medium">{label}</p><p className="text-xs text-app-text-muted">{description}</p></div>
      <button type="button" role="switch" aria-label={label} aria-checked={displaySettings[key]} onClick={() => toggle(key)} className={`rounded-full border px-3 py-1 text-xs ${displaySettings[key] ? "border-app-accent text-app-accent" : "border-app-border text-app-text-muted"} disabled:cursor-not-allowed disabled:opacity-50`}>{displaySettings[key] ? m.common_enabled() : m.common_disabled()}</button>
    </div>)}
    <div className="space-y-2">
      <label htmlFor="radio-volume" className="block font-medium">{m.settings_radio_volume()} — {Math.round(volume * 100)}%</label>
      <input id="radio-volume" type="range" min="0" max="100" step="1" value={Math.round(volume * 100)} onChange={(event) => setVolume(Number(event.target.value) / 100)} onPointerUp={commitVolume} onKeyUp={commitVolume} onBlur={commitVolume} className="w-full accent-app-accent" />
    </div>
    <div className="space-y-2">
      <label htmlFor="radio-proximity-beep-volume" className="block font-medium">{m.settings_radio_proximity_beep_volume()} — {Math.round(beepVolume * 100)}%</label>
      <input id="radio-proximity-beep-volume" type="range" min="0" max="100" step="1" value={Math.round(beepVolume * 100)} onChange={(event) => setBeepVolume(Number(event.target.value) / 100)} onPointerUp={commitBeepVolume} onKeyUp={commitBeepVolume} onBlur={commitBeepVolume} className="w-full accent-app-accent" />
    </div>
    {saveError && <p role="alert" className="text-sm text-status-danger">{m.settings_radio_save_failed()}</p>}
  </div>;
}
