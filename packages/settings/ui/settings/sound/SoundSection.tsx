import { SOUND_PRESETS, getCountdownVolume, getSoundEnabled, getSoundType, getSoundUrl, getSoundVolume, setCountdownVolume, setSoundEnabled, setSoundType, setSoundUrl, setSoundVolume } from "@raceiq/client-platform/settings/settings-storage";
import { m } from "@raceiq/client-platform/messages";
import { playBlip, preloadSound, previewCountdownTone, removeCachedSound } from "@raceiq/client-platform/media/sound";
import { previewProximityBeep } from "@raceiq/live-engineer/ui";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { Label } from "@raceiq/client-ui/label";
import { Switch } from "@raceiq/client-ui/switch";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useEffect, useState } from "react";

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
    <section>
      <h2 className="text-lg font-semibold text-app-text mb-1">{m.label_sound()}</h2>
      <p className="text-sm text-app-text-muted mb-4">{m.settings_sound_desc()}</p>
      <div className="flex items-center gap-3 mb-4">
        <Label htmlFor="settings-sound-enabled" className="text-app-text-secondary">
          {m.settings_sound_sector_blip()}
        </Label>
        <Switch
          id="settings-sound-enabled"
          checked={soundEnabled}
          aria-label={m.settings_sound_sector_blip()}
          onCheckedChange={(checked) => {
            setSoundEnabledState(checked);
            setSoundEnabled(checked);
          }}
        />
        <span className="text-sm text-app-text-muted">{soundEnabled ? m.common_on() : m.common_off()}</span>
      </div>
      <div className="mb-4">
        <Label className="text-app-text-secondary mb-2 block">{m.settings_sound_preset()}</Label>
        <div className="flex flex-wrap gap-1.5">
          {SOUND_PRESETS.map((p) => (
            <Button
              key={p.id}
              size="sm"
              variant={soundType === p.id ? "default" : "outline"}
              onClick={() => {
                setSoundTypeState(p.id);
                setSoundType(p.id);
                if (p.id !== "url") preloadSound(`/sounds/${p.id}.mp3`);
                playBlip(1);
              }}
              className="text-xs"
            >
              {p.label}
            </Button>
          ))}
        </div>
      </div>
      {soundType === "url" && (
        <div className="mb-4">
          <Label htmlFor="sound-url" className="text-app-text-secondary mb-2 block">
            {m.settings_sound_url_label()}
          </Label>
          <p className="text-xs text-app-text-muted mb-2">{m.settings_sound_url_desc()}</p>
          <div className="flex gap-2">
            <Input id="sound-url" value={soundUrl} onChange={(e) => setSoundUrlState(e.target.value)} placeholder="https://example.com/beep.mp3" className="flex-1" />
            <Button
              size="sm"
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
        </div>
      )}
      <div className="mb-4">
        <Label htmlFor="sound-volume" className="text-app-text-secondary mb-2 block">
          {m.label_volume()} — {Math.round(soundVolume * 100)}%
        </Label>
        <input
          id="sound-volume"
          type="range"
          min="0"
          max="100"
          value={Math.round(soundVolume * 100)}
          onChange={(e) => {
            const v = Number.parseInt(e.target.value, 10) / 100;
            setSoundVolumeState(v);
            setSoundVolume(v);
          }}
        />
      </div>
      <div>
        <Label className="text-app-text-secondary mb-2 block">{m.label_preview()}</Label>
        <Button size="sm" variant="outline" onClick={() => playBlip(1.25)}>
          {m.settings_sound_play()}
        </Button>
      </div>
      <div className="mt-6 pt-4 border-t border-app-border">
        <Label htmlFor="countdown-volume" className="text-app-text-secondary mb-2 block">
          {m.settings_sound_countdown_volume()} — {Math.round(countdownVolume * 100)}%
        </Label>
        <div className="flex items-center gap-3">
          <input
            id="countdown-volume"
            type="range"
            min="0"
            max="100"
            value={Math.round(countdownVolume * 100)}
            onChange={(e) => {
              const v = Number.parseInt(e.target.value, 10) / 100;
              setCountdownVolumeState(v);
              setCountdownVolume(v);
            }}
            onPointerUp={previewCountdownTone}
            onKeyUp={previewCountdownTone}
          />
          <Button size="sm" variant="outline" onClick={previewCountdownTone}>
            {m.settings_sound_play()}
          </Button>
        </div>
      </div>
      <div className="mt-6 pt-4 border-t border-app-border">
        <Label htmlFor="proximity-beep-volume" className="text-app-text-secondary mb-2 block">
          {m.settings_radio_proximity_beep_volume()} — {Math.round(proximityVolume * 100)}%
        </Label>
        <div className="flex items-center gap-3">
          <input
            id="proximity-beep-volume"
            type="range"
            min="0"
            max="100"
            value={Math.round(proximityVolume * 100)}
            onChange={(e) => setProximityVolume(Number.parseInt(e.target.value, 10) / 100)}
            onPointerUp={commitProximityVolume}
            onKeyUp={commitProximityVolume}
          />
          <Button size="sm" variant="outline" onClick={() => previewProximityBeep(proximityVolume)}>
            {m.settings_sound_play()}
          </Button>
        </div>
      </div>
    </section>
  );
}
