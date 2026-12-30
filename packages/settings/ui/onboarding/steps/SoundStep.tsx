import { SOUND_PRESETS, getSoundEnabled, getSoundType, getSoundVolume, setSoundEnabled, setSoundType, setSoundVolume } from "@raceiq/client-platform/settings/settings-storage";
import { m } from "@raceiq/client-platform/messages";
import { playBlip, preloadSound } from "@raceiq/client-platform/media/sound";
import { Button } from "@raceiq/client-ui/button";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import { useState } from "react";
import { PillToggle } from "../../settings/PillToggle";
import { PreviewText } from "../PreviewText";
import { SectorTimes } from "../SectorTimes";
import { StepFrame } from "../StepFrame";

export function SoundStep() {
  const [enabled, setEnabled] = useState(() => getSoundEnabled());
  const [type, setType] = useState(() => getSoundType());
  const [volume, setVolume] = useState(() => getSoundVolume());
  const percent = Math.round(volume * 100);
  const preview = (
    <div>
      {enabled
        ? <PreviewText title={SOUND_PRESETS.find(({ id }) => id === type)?.label ?? type} detail={m.ob_preview_sound_on({ volume: percent })} />
        : <PreviewText title={m.ob_preview_silent()} detail={m.ob_preview_sound_off()} />}
      <SectorTimes />
    </div>
  );
  return (
    <StepFrame title={m.ob_sound_title()} help={m.ob_sound_desc()} previewTitle={m.ob_preview_sound()} example preview={preview}>
      <SettingRow id="onboarding-sound" htmlFor="onboarding-sound-enabled" label={m.ob_sound_sector_blip()}>
        <Switch
          id="onboarding-sound-enabled"
          checked={enabled}
          aria-label={m.ob_sound_sector_blip()}
          onCheckedChange={(checked) => {
            setEnabled(checked);
            setSoundEnabled(checked);
          }}
        />
      </SettingRow>
      {enabled && (
        <>
          <SettingRow id="onboarding-sound-preset" label={m.ob_sound_preset()}>
            <PillToggle
              ariaLabel={m.ob_sound_preset()}
              value={type}
              options={SOUND_PRESETS.map(({ id, label }) => ({ value: id, label }))}
              onValueChange={(id) => {
                setType(id);
                setSoundType(id);
                if (id !== "url") preloadSound(`/sounds/${id}.mp3`);
                playBlip(1);
              }}
            />
          </SettingRow>
          <SettingRow id="onboarding-sound-volume-row" htmlFor="onboarding-sound-volume" label={m.label_volume()}>
            <input
              id="onboarding-sound-volume"
              type="range"
              min="0"
              max="100"
              value={percent}
              onChange={(e) => {
                const next = Number.parseInt(e.target.value, 10) / 100;
                setVolume(next);
                setSoundVolume(next);
              }}
              className="w-36 accent-app-text"
            />
            <span className="w-10 text-right text-app-detail tabular-nums text-app-text-secondary">{percent}%</span>
            <Button variant="outline" className="!rounded-full" onClick={() => playBlip(1.25)}>{m.label_preview()}</Button>
          </SettingRow>
        </>
      )}
    </StepFrame>
  );
}
