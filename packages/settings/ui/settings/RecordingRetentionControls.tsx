import { m } from "@raceiq/client-platform/messages";
import { Alert, AlertDescription } from "@raceiq/client-ui/alert";
import { Field, FieldContent, FieldDescription, FieldLabel, FieldSet, FieldTitle } from "@raceiq/client-ui/field";
import { Switch } from "@raceiq/client-ui/switch";
import { Button } from "@raceiq/client-ui/button";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { useEffect, useState } from "react";
import { isRecordingRetentionPolicyValid, RECORDING_FREQUENCIES_HZ } from "@raceiq/shared/platform/runtime/recording-frequency";

const AGE_OPTIONS = [30, 90, 180, 365] as const;
const OPPONENT_AGE_OPTIONS = [7, ...AGE_OPTIONS] as const;
type RetentionDraft = Pick<DisplaySettings, "recordLmuOpponents" | "sessionDownsampleEnabled" | "sessionDownsampleAgeDays" | "sessionDownsampleFrequencyHz" | "sessionCleanupEnabled" | "sessionCleanupAgeDays" | "opponentRemovalEnabled" | "opponentRemovalAgeDays">;

function fromSettings(settings: RetentionDraft): RetentionDraft {
  return {
    recordLmuOpponents: settings.recordLmuOpponents,
    sessionDownsampleEnabled: settings.sessionDownsampleEnabled,
    sessionDownsampleAgeDays: settings.sessionDownsampleAgeDays,
    sessionDownsampleFrequencyHz: settings.sessionDownsampleFrequencyHz,
    sessionCleanupEnabled: settings.sessionCleanupEnabled,
    sessionCleanupAgeDays: settings.sessionCleanupAgeDays,
    opponentRemovalEnabled: settings.opponentRemovalEnabled,
    opponentRemovalAgeDays: settings.opponentRemovalAgeDays,
  };
}

function sameDraft(a: RetentionDraft, b: RetentionDraft) {
  return (
    a.recordLmuOpponents === b.recordLmuOpponents &&
    a.sessionDownsampleEnabled === b.sessionDownsampleEnabled &&
    a.sessionDownsampleAgeDays === b.sessionDownsampleAgeDays &&
    a.sessionDownsampleFrequencyHz === b.sessionDownsampleFrequencyHz &&
    a.sessionCleanupEnabled === b.sessionCleanupEnabled &&
    a.sessionCleanupAgeDays === b.sessionCleanupAgeDays &&
    a.opponentRemovalEnabled === b.opponentRemovalEnabled &&
    a.opponentRemovalAgeDays === b.opponentRemovalAgeDays
  );
}

interface AgeSelectProps<Days extends number> {
  id: string;
  label: string;
  options: readonly Days[];
  value: Days;
  disabled: boolean;
  invalid?: boolean;
  isUnavailable?: (days: Days) => boolean;
  onChange: (days: Days) => void;
}

function AgeSelect<Days extends number>({ id, label, options, value, disabled, invalid = false, isUnavailable, onChange }: AgeSelectProps<Days>) {
  return (
    <Field data-invalid={invalid || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <select
        id={id}
        aria-invalid={invalid}
        className="h-9 w-full rounded-md border border-app-border-input bg-app-surface px-3 text-sm text-app-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-app-accent disabled:cursor-not-allowed disabled:opacity-50"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value) as Days)}
      >
        {options.map((days) => (
          <option key={days} value={days} disabled={isUnavailable?.(days)}>
            {m.sessions_cleanup_age_option({ days })}
          </option>
        ))}
      </select>
    </Field>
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
    <FieldSet className="gap-3">
      <Field orientation="horizontal" className="items-start">
        <FieldContent>
          <FieldTitle>{m.storage_record_lmu_opponents_label()}</FieldTitle>
          <FieldDescription>{m.storage_record_lmu_opponents_description()}</FieldDescription>
          <FieldDescription>{m.storage_record_lmu_opponents_next_session()}</FieldDescription>
        </FieldContent>
        <Switch
          aria-label={m.storage_record_lmu_opponents_label()}
          checked={draft.recordLmuOpponents}
          disabled={locked}
          onCheckedChange={(checked) => update({ recordLmuOpponents: checked })}
        />
      </Field>
      <div className="grid grid-cols-1 gap-x-6 gap-y-4 md:grid-cols-2">
        <section className="flex min-w-0 flex-col gap-3">
          <Field orientation="horizontal" className="items-start">
            <FieldContent>
              <FieldTitle>{m.storage_auto_downsample_label()}</FieldTitle>
              <FieldDescription>{m.storage_auto_downsample_description()}</FieldDescription>
            </FieldContent>
            <Switch
              aria-label={m.storage_auto_downsample_label()}
              checked={draft.sessionDownsampleEnabled}
              disabled={locked}
              onCheckedChange={(checked) => update({ sessionDownsampleEnabled: checked })}
            />
          </Field>
          <AgeSelect
            id="retention-downsample-age"
            label={m.storage_downsample_after()}
            options={AGE_OPTIONS}
            value={draft.sessionDownsampleAgeDays}
            invalid={policyInvalid}
            disabled={locked}
            isUnavailable={(days) => draft.sessionDownsampleEnabled && draft.sessionCleanupEnabled && days >= draft.sessionCleanupAgeDays}
            onChange={(days) => update({ sessionDownsampleAgeDays: days })}
          />
          <Field>
            <FieldLabel htmlFor="retention-downsample-frequency">{m.storage_downsample_frequency()}</FieldLabel>
            <select
              id="retention-downsample-frequency"
              className="h-9 w-full rounded-md border border-app-border-input bg-app-surface px-3 text-sm text-app-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-app-accent disabled:cursor-not-allowed disabled:opacity-50"
              value={draft.sessionDownsampleFrequencyHz}
              disabled={locked}
              onChange={(event) => update({ sessionDownsampleFrequencyHz: Number(event.target.value) as (typeof RECORDING_FREQUENCIES_HZ)[number] })}
            >
              {RECORDING_FREQUENCIES_HZ.map((hz) => (
                <option key={hz} value={hz}>
                  {hz} Hz
                </option>
              ))}
            </select>
          </Field>
        </section>
        <section className="flex min-w-0 flex-col gap-3">
          <Field orientation="horizontal" className="items-start">
            <FieldContent>
              <FieldTitle>{m.storage_auto_cleanup_label()}</FieldTitle>
              <FieldDescription>{m.storage_auto_cleanup_desc()}</FieldDescription>
            </FieldContent>
            <Switch aria-label={m.storage_auto_cleanup_label()} checked={draft.sessionCleanupEnabled} disabled={locked} onCheckedChange={(checked) => update({ sessionCleanupEnabled: checked })} />
          </Field>
          <AgeSelect
            id="retention-delete-age"
            label={m.storage_delete_after()}
            options={AGE_OPTIONS}
            value={draft.sessionCleanupAgeDays}
            invalid={policyInvalid}
            disabled={locked}
            isUnavailable={(days) => draft.sessionDownsampleEnabled && draft.sessionCleanupEnabled && days <= draft.sessionDownsampleAgeDays}
            onChange={(days) => update({ sessionCleanupAgeDays: days })}
          />
        </section>
        <section className="flex min-w-0 flex-col gap-3">
          <Field orientation="horizontal" className="items-start">
            <FieldContent>
              <FieldTitle>{m.storage_auto_opponent_removal_label()}</FieldTitle>
              <FieldDescription>{m.storage_auto_opponent_removal_desc()}</FieldDescription>
            </FieldContent>
            <Switch
              aria-label={m.storage_auto_opponent_removal_label()}
              checked={draft.opponentRemovalEnabled}
              disabled={locked}
              onCheckedChange={(checked) => update({ opponentRemovalEnabled: checked })}
            />
          </Field>
          <AgeSelect
            id="retention-opponent-age"
            label={m.storage_remove_opponents_after()}
            options={OPPONENT_AGE_OPTIONS}
            value={draft.opponentRemovalAgeDays}
            disabled={locked}
            onChange={(days) => update({ opponentRemovalAgeDays: days })}
          />
        </section>
      </div>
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
      {saved && (
        <p role="status" className="text-sm text-muted-foreground">
          {m.storage_retention_saved()}
        </p>
      )}
      <div className="flex justify-end">
        <Button type="button" variant="outline" disabled={locked || !dirty || policyInvalid} onClick={() => void save()}>
          {saveSettings.isPending ? m.common_saving() : m.common_save()}
        </Button>
      </div>
    </FieldSet>
  );
}
