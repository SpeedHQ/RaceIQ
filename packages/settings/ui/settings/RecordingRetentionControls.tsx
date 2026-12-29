import { m } from "@raceiq/client-platform/messages";
import { Alert, AlertDescription } from "@raceiq/client-ui/alert";
import { NativeSelect } from "@raceiq/client-ui/native-select";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import { Button } from "@raceiq/client-ui/button";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { useEffect, useState } from "react";
import { isRecordingRetentionPolicyValid, RECORDING_FREQUENCIES_HZ } from "@raceiq/shared/platform/runtime/recording-frequency";

const AGE_OPTIONS = [30, 90, 180, 365] as const;
type AgeDays = (typeof AGE_OPTIONS)[number];
type RetentionDraft = Pick<DisplaySettings, "recordLmuOpponents" | "sessionDownsampleEnabled" | "sessionDownsampleAgeDays" | "sessionDownsampleFrequencyHz" | "sessionCleanupEnabled" | "sessionCleanupAgeDays">;

function fromSettings(settings: RetentionDraft): RetentionDraft {
  return {
    recordLmuOpponents: settings.recordLmuOpponents,
    sessionDownsampleEnabled: settings.sessionDownsampleEnabled,
    sessionDownsampleAgeDays: settings.sessionDownsampleAgeDays,
    sessionDownsampleFrequencyHz: settings.sessionDownsampleFrequencyHz,
    sessionCleanupEnabled: settings.sessionCleanupEnabled,
    sessionCleanupAgeDays: settings.sessionCleanupAgeDays,
  };
}

function sameDraft(a: RetentionDraft, b: RetentionDraft) {
  return (
    a.recordLmuOpponents === b.recordLmuOpponents &&
    a.sessionDownsampleEnabled === b.sessionDownsampleEnabled &&
    a.sessionDownsampleAgeDays === b.sessionDownsampleAgeDays &&
    a.sessionDownsampleFrequencyHz === b.sessionDownsampleFrequencyHz &&
    a.sessionCleanupEnabled === b.sessionCleanupEnabled &&
    a.sessionCleanupAgeDays === b.sessionCleanupAgeDays
  );
}

export function RecordingRetentionControls({ disabled = false }: { disabled?: boolean }) {
  const { displaySettings, settingsLoaded } = useSettings();
  const saveSettings = useSaveSettings();
  const [baseline, setBaseline] = useState<RetentionDraft | null>(null);
  const [draft, setDraft] = useState<RetentionDraft | null>(null);
  const [saveError, setSaveError] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!settingsLoaded) return;
    const incoming = fromSettings(displaySettings);
    if (baseline === null || draft === null) {
      setBaseline(incoming);
      setDraft(incoming);
      return;
    }
    if (!sameDraft(incoming, baseline)) {
      if (sameDraft(draft, baseline)) setDraft(incoming);
      setBaseline(incoming);
    }
  }, [settingsLoaded, displaySettings, baseline, draft]);

  if (!draft || !baseline) return null;
  const policyInvalid = !isRecordingRetentionPolicyValid(draft);
  const dirty = !sameDraft(draft, baseline);
  const locked = disabled || !settingsLoaded || saveSettings.isPending;
  const update = (changes: Partial<RetentionDraft>) => {
    setDraft((current) => (current ? { ...current, ...changes } : current));
    setSaveError(false);
    setSaved(false);
  };
  const save = async () => {
    if (policyInvalid || !dirty || locked) return;
    setSaveError(false);
    setSaved(false);
    try {
      const savedValues = { ...draft };
      const changes = Object.fromEntries(Object.entries(savedValues).filter(([key, value]) => value !== baseline[key as keyof RetentionDraft]));
      await saveSettings.mutateAsync(changes);
      setBaseline(savedValues);
      setDraft(savedValues);
      setSaved(true);
    } catch {
      setDraft(baseline);
      setSaveError(true);
    }
  };

  return (
    <div className="space-y-6">
      <SettingRow
        id="record-lmu-opponents"
        label={m.storage_record_lmu_opponents_label()}
        help={<><p>{m.storage_record_lmu_opponents_description()}</p><p>{m.storage_record_lmu_opponents_next_session()}</p></>}
      >
        <Switch
          aria-label={m.storage_record_lmu_opponents_label()}
          checked={draft.recordLmuOpponents}
          disabled={locked}
          onCheckedChange={(checked) => update({ recordLmuOpponents: checked })}
        />
      </SettingRow>
      <SettingRow id="retention-downsample" label={m.storage_auto_downsample_label()} help={m.storage_auto_downsample_description()}>
        <Switch
          aria-label={m.storage_auto_downsample_label()}
          checked={draft.sessionDownsampleEnabled}
          disabled={locked}
          onCheckedChange={(checked) => update({ sessionDownsampleEnabled: checked })}
        />
      </SettingRow>
      <SettingRow id="retention-downsample-age" htmlFor="retention-downsample-age" label={m.storage_downsample_after()}>
        <NativeSelect
          id="retention-downsample-age"
          aria-invalid={policyInvalid}
          className="w-40"
          value={draft.sessionDownsampleAgeDays}
          disabled={locked}
          onChange={(event) => update({ sessionDownsampleAgeDays: Number(event.target.value) as AgeDays })}
        >
          {AGE_OPTIONS.map((days) => (
            <option key={days} value={days} disabled={draft.sessionDownsampleEnabled && draft.sessionCleanupEnabled && days >= draft.sessionCleanupAgeDays}>
              {m.sessions_cleanup_age_option({ days })}
            </option>
          ))}
        </NativeSelect>
      </SettingRow>
      <SettingRow id="retention-downsample-frequency" htmlFor="retention-downsample-frequency" label={m.storage_downsample_frequency()}>
        <NativeSelect
          id="retention-downsample-frequency"
          className="w-40"
          value={draft.sessionDownsampleFrequencyHz}
          disabled={locked}
          onChange={(event) => update({ sessionDownsampleFrequencyHz: Number(event.target.value) as (typeof RECORDING_FREQUENCIES_HZ)[number] })}
        >
          {RECORDING_FREQUENCIES_HZ.map((hz) => <option key={hz} value={hz}>{hz} Hz</option>)}
        </NativeSelect>
      </SettingRow>
      <SettingRow id="retention-cleanup" label={m.storage_auto_cleanup_label()} help={m.storage_auto_cleanup_desc()}>
        <Switch aria-label={m.storage_auto_cleanup_label()} checked={draft.sessionCleanupEnabled} disabled={locked} onCheckedChange={(checked) => update({ sessionCleanupEnabled: checked })} />
      </SettingRow>
      <SettingRow id="retention-delete-age" htmlFor="retention-delete-age" label={m.storage_delete_after()}>
        <NativeSelect
          id="retention-delete-age"
          aria-invalid={policyInvalid}
          className="w-40"
          value={draft.sessionCleanupAgeDays}
          disabled={locked}
          onChange={(event) => update({ sessionCleanupAgeDays: Number(event.target.value) as AgeDays })}
        >
          {AGE_OPTIONS.map((days) => (
            <option key={days} value={days} disabled={draft.sessionDownsampleEnabled && draft.sessionCleanupEnabled && days <= draft.sessionDownsampleAgeDays}>
              {m.sessions_cleanup_age_option({ days })}
            </option>
          ))}
        </NativeSelect>
      </SettingRow>
      {policyInvalid && (
        <Alert variant="destructive">
          <AlertDescription>{m.storage_retention_policy_error()}</AlertDescription>
        </Alert>
      )}
      {saveError && (
        <Alert variant="destructive">
          <AlertDescription>{m.storage_save_failed()}</AlertDescription>
        </Alert>
      )}
      {saved && <p role="status" className="text-app-detail text-app-text-secondary">{m.storage_retention_saved()}</p>}
      <Button type="button" className="!rounded-full" disabled={locked || !dirty || policyInvalid} onClick={() => void save()}>
        {saveSettings.isPending ? m.common_saving() : m.common_save()}
      </Button>
    </div>
  );
}
