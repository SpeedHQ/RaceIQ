import { SOUND_PRESETS, getCountdownVolume, getSoundEnabled, getSoundType, getSoundUrl, getSoundVolume, setCountdownVolume, setSoundEnabled, setSoundType, setSoundUrl, setSoundVolume } from "@raceiq/client-platform/settings/settings-storage";
import { m } from "@raceiq/client-platform/messages";
import { playBlip, preloadSound, previewCountdownTone, removeCachedSound } from "@raceiq/client-platform/media/sound";
import { previewProximityBeep } from "@raceiq/live-engineer/ui";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useEffect, useState } from "react";
import { PillToggle } from "../PillToggle";

export function SoundSection() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [soundEnabled, setSoundEnabledState] = useState(() => getSoundEnabled());
  const [soundVolume, setSoundVolumeState] = useState(() => getSoundVolume());
  const [countdownVolume, setCountdownVolumeState] = useState(() => getCountdownVolume());
  const [proximityVolume, setProximityVolume] = useState(displaySettings.radioProximityBeepVolume);
  const [soundType, setSoundTypeState] = useState(() => getSoundType());
  const [soundUrl, setSoundUrlState] = useState(() => getSoundUrl());
  useEffect(() => setProximityVolume(displaySettings.radioProximityBeepVolume), [displaySettings.radioProximityBeepVolume]);
  const commitProximityVolume = () => {
    const next = Math.min(1, Math.max(0, proximityVolume));
    previewProximityBeep(next);
    if (next !== displaySettings.radioProximityBeepVolume) saveSettings.mutate({ radioProximityBeepVolume: next });
  };
  return (
    <div className="space-y-6">
      <p className="text-app-detail text-app-text-secondary">{m.settings_sound_desc()}</p>
      <SettingRow id="sound-enabled" htmlFor="settings-sound-enabled" label={m.settings_sound_sector_blip()}>
        <span className="text-app-detail text-app-text-secondary">{soundEnabled ? m.common_on() : m.common_off()}</span>
        <Switch
          id="settings-sound-enabled"
          checked={soundEnabled}
          aria-label={m.settings_sound_sector_blip()}
          onCheckedChange={(checked) => {
            setSoundEnabledState(checked);
            setSoundEnabled(checked);
          }}
        />
      </SettingRow>
      <SettingRow id="sound-preset" label={m.settings_sound_preset()}>
        <PillToggle
          ariaLabel={m.settings_sound_preset()}
          options={SOUND_PRESETS.map(({ id, label }) => ({ value: id, label }))}
          value={soundType}
          onValueChange={(id) => {
            setSoundTypeState(id);
            setSoundType(id);
            if (id !== "url") preloadSound(`/sounds/${id}.mp3`);
            playBlip(1);
          }}
        />
      </SettingRow>
      {soundType === "url" && (
        <SettingRow id="sound-url" htmlFor="sound-url" label={m.settings_sound_url_label()} help={m.settings_sound_url_desc()} stacked>
          <div className="flex gap-2">
            <Input id="sound-url" value={soundUrl} onChange={(e) => setSoundUrlState(e.target.value)} placeholder="https://example.com/beep.mp3" className="min-w-0 flex-1" />
            <Button
              className="!rounded-full"
              onClick={() => {
                const previousUrl = getSoundUrl();
                setSoundUrl(soundUrl);
                if (previousUrl !== soundUrl) removeCachedSound(previousUrl);
                if (soundUrl) preloadSound(soundUrl);
              }}
            >
              {m.common_save()}
            </Button>
          </div>
        </SettingRow>
      )}
      <VolumeRow
        id="sound-volume"
        label={m.label_volume()}
        volume={soundVolume}
        onChange={(volume) => {
          setSoundVolumeState(volume);
          setSoundVolume(volume);
        }}
        onPlay={() => playBlip(1.25)}
      />
      <VolumeRow
        id="countdown-volume"
        label={m.settings_sound_countdown_volume()}
        volume={countdownVolume}
        onChange={(volume) => {
          setCountdownVolumeState(volume);
          setCountdownVolume(volume);
        }}
        onRelease={previewCountdownTone}
        onPlay={previewCountdownTone}
      />
      <VolumeRow
        id="proximity-beep-volume"
        label={m.settings_radio_proximity_beep_volume()}
        volume={proximityVolume}
        onChange={setProximityVolume}
        onRelease={commitProximityVolume}
        onPlay={() => previewProximityBeep(proximityVolume)}
      />
    </div>
  );
}

function VolumeRow({ id, label, volume, onChange, onRelease, onPlay }: { id: string; label: string; volume: number; onChange: (volume: number) => void; onRelease?: () => void; onPlay: () => void }) {
  const percent = Math.round(volume * 100);
  return (
    <SettingRow id={id} htmlFor={id} label={label}>
      <input
        id={id}
        type="range"
        min="0"
        max="100"
        value={percent}
        onChange={(e) => onChange(Number.parseInt(e.target.value, 10) / 100)}
        onPointerUp={onRelease}
        onKeyUp={onRelease}
        className="w-36 accent-app-accent"
      />
      <span className="w-10 text-right text-app-detail tabular-nums text-app-text-secondary">{percent}%</span>
      <Button size="sm" variant="outline" className="!rounded-full" onClick={onPlay}>{m.settings_sound_play()}</Button>
    </SettingRow>
  );
}
