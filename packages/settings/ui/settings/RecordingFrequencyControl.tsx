import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useState } from "react";
import { RECORDING_FREQUENCIES_HZ, type RecordingFrequencyHz } from "@raceiq/shared/platform/runtime/recording-frequency";
import { PillToggle } from "./PillToggle";

export function RecordingFrequencyControl({ row = false }: { row?: boolean }) {
  const { displaySettings, settingsLoaded } = useSettings();
  const saveSettings = useSaveSettings();
  const [saveFailed, setSaveFailed] = useState(false);

  async function selectFrequency(frequencyHz: RecordingFrequencyHz) {
    setSaveFailed(false);
    try {
      await saveSettings.mutateAsync({ recordingFrequencyHz: frequencyHz });
    } catch {
      setSaveFailed(true);
    }
  }

  const failure = saveFailed && <p role="alert" className="text-sm text-status-danger">{m.label_failed_to_save()}</p>;
  if (row) {
    return (
      <SettingRow id="recording-frequency" label={m.recording_frequency_label()} help={m.recording_frequency_description()} stacked>
        <fieldset disabled={!settingsLoaded || saveSettings.isPending} className="min-w-0">
          <PillToggle
            ariaLabel={m.recording_frequency_label()}
            value={String(displaySettings.recordingFrequencyHz)}
            onValueChange={(value) => {
              const frequency = RECORDING_FREQUENCIES_HZ.find((hz) => String(hz) === value);
              if (frequency) void selectFrequency(frequency);
            }}
            options={RECORDING_FREQUENCIES_HZ.map((hz) => ({ value: String(hz), label: `${hz} Hz` }))}
          />
        </fieldset>
        {failure}
      </SettingRow>
    );
  }
  return (
    <fieldset disabled={!settingsLoaded || saveSettings.isPending} className="space-y-2">
      <legend className="text-sm font-semibold text-app-text">{m.recording_frequency_label()}</legend>
      <p id="recording-frequency-description" className="text-sm text-app-text-muted">{m.recording_frequency_description()}</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label={m.recording_frequency_label()} aria-describedby="recording-frequency-description">
        {RECORDING_FREQUENCIES_HZ.map((frequencyHz) => (
          <Button
            key={frequencyHz}
            type="button"
            size="sm"
            variant={displaySettings.recordingFrequencyHz === frequencyHz ? "selected-toggle" : "outline"}
            aria-pressed={displaySettings.recordingFrequencyHz === frequencyHz}
            onClick={() => void selectFrequency(frequencyHz)}
          >
            {frequencyHz} Hz
          </Button>
        ))}
      </div>
      {failure}
    </fieldset>
  );
}
