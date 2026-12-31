import { m } from "@raceiq/client-platform/messages";
import { Input } from "@raceiq/client-ui/input";
import { Label } from "@raceiq/client-ui/label";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { type RefObject, useImperativeHandle, useRef, useState } from "react";
import { PreviewText } from "../PreviewText";
import { SectorTimes } from "../SectorTimes";
import { StepFrame } from "../StepFrame";

function SharedLapPreview({ name }: { name: string }) {
  return (
    <div>
      <PreviewText title={name || m.ob_preview_no_name()} detail="Brands Hatch, GT3" />
      <SectorTimes lapTime="1:24.318" />
    </div>
  );
}

/** Saves the name; false keeps the wizard on this step. */
export type ProfileStepHandle = { save(): Promise<boolean> };

/** `suggestedName` fills the field until the driver saved or typed a name. */
export function ProfileStep({ suggestedName = "", handleRef, onSavingChange }: {
  suggestedName?: string;
  handleRef: RefObject<ProfileStepHandle | null>;
  onSavingChange: (saving: boolean) => void;
}) {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [typed, setTyped] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const isSaving = useRef(false);
  const name = typed ?? (displaySettings.driverName || suggestedName);
  const save = async (): Promise<boolean> => {
    if (isSaving.current) return false;
    isSaving.current = true;
    setFailed(false);
    setSaving(true);
    onSavingChange(true);
    try {
      await saveSettings.mutateAsync({ driverName: name.trim() });
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      isSaving.current = false;
      setSaving(false);
      onSavingChange(false);
    }
  };
  useImperativeHandle(handleRef, () => ({ save }));
  return (
    <StepFrame title={m.ob_profile_title()} help={m.ob_profile_desc()} previewTitle={m.ob_preview_profile()} example preview={<SharedLapPreview name={name.trim()} />}>
      <div className="grid max-w-105 gap-2">
        <Label htmlFor="driver-name" className="text-app-subtext text-app-text">{m.ob_profile_name_label()}</Label>
        <Input
          id="driver-name"
          value={name}
          disabled={saving}
          onChange={(e) => { setTyped(e.target.value); setFailed(false); }}
          placeholder={m.ob_profile_name_placeholder()}
          className="h-11.5 !rounded-xl border-transparent bg-app-surface px-4 text-app-body dark:bg-app-surface"
        />
        {failed && <p role="alert" className="text-app-subtext text-status-danger">{m.ob_profile_save_failed()}</p>}
        {saving && <p role="status" className="text-app-subtext text-app-text-secondary">{m.ob_profile_saving()}</p>}
      </div>
    </StepFrame>
  );
}
