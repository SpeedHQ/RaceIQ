import { m } from "@raceiq/client-platform/messages";
import { Input } from "@raceiq/client-ui/input";
import { Label } from "@raceiq/client-ui/label";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { OnlineCommandResult, OnlineState } from "@raceiq/online/contracts";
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

export function ProfileStep({ onlineIntent, onlineState, canMutate = true, setDisplayName, handleRef, onSavingChange }: {
  onlineIntent: boolean;
  onlineState?: OnlineState;
  canMutate?: boolean;
  setDisplayName?: (name: string) => Promise<OnlineCommandResult | undefined>;
  handleRef: RefObject<ProfileStepHandle | null>;
  onSavingChange: (saving: boolean) => void;
}) {
  const { displaySettings, settingsLoaded } = useSettings();
  const saveSettings = useSaveSettings();
  const account = onlineIntent && onlineState?.connection.status === "connected" ? onlineState.connection.account : undefined;
  const accountKey = onlineIntent ? account ? `${onlineState!.accountEpoch}:${account.userId}` : `online:${onlineState?.accountEpoch ?? "pending"}` : "offline";
  const [name, setName] = useState(onlineIntent ? "" : displaySettings.driverName ?? "");
  const [error, setError] = useState<"invalid" | "save" | false>(false);
  const [saving, setSaving] = useState(false);
  const dirty = useRef(false);
  const currentKey = useRef(accountKey);
  const latest = useRef({ name, accountKey, onlineIntent, onlineState, canMutate, setDisplayName });
  latest.current = { name, accountKey, onlineIntent, onlineState, canMutate, setDisplayName };
  useEffect(() => {
    if (currentKey.current !== accountKey) {
      currentKey.current = accountKey;
      dirty.current = false;
      setName(onlineIntent ? "" : displaySettings.driverName ?? "");
      setError(false);
    } else if (!dirty.current) {
      if (!onlineIntent && settingsLoaded) setName(displaySettings.driverName ?? "");
    }
  }, [accountKey, account?.displayName, displaySettings.driverName, onlineIntent, settingsLoaded]);
  const savingRef = useRef(false);
  const save = async (): Promise<boolean> => {
    if (savingRef.current || (latest.current.onlineIntent && !latest.current.canMutate)) return false;
    savingRef.current = true;
    const captured = latest.current;
    const originalKey = captured.accountKey;
    const trimmed = captured.name.trim();
    const connection = captured.onlineState?.connection;
    if (captured.onlineIntent && connection?.status === "connected" && trimmed && (Array.from(trimmed).length > 80 || /\p{Cc}/u.test(trimmed))) {
      setError("invalid");
      savingRef.current = false;
      return false;
    }
    setError(false);
    setSaving(true);
    onSavingChange(true);
    try {
      if (captured.onlineIntent) {
        if (connection?.status !== "connected") throw new Error("Online profile unavailable");
        let confirmedName = connection.account.displayName;
        if (trimmed) {
          if (!captured.setDisplayName) throw new Error("Online profile save unavailable");
          const response = await captured.setDisplayName(trimmed);
          const returned = response?.state;
          if (!response?.ok || !returned || returned.accountEpoch !== captured.onlineState?.accountEpoch || returned.connection.status !== "connected" || returned.connection.account.userId !== connection.account.userId) throw new Error("Online profile save failed");
          confirmedName = returned.connection.account.displayName;
        }
        if (latest.current.accountKey !== originalKey) return false;
        await saveSettings.mutateAsync({ driverName: confirmedName });
      } else {
        await saveSettings.mutateAsync({ driverName: trimmed });
      }
      if (latest.current.accountKey !== originalKey) return false;
      dirty.current = false;
      return true;
    } catch {
      setError("save");
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
      onSavingChange(false);
    }
  };
  useEffect(() => {
    handleRef.current = { save };
    return () => { handleRef.current = null; };
  }, [handleRef, accountKey]);
  return (
    <StepFrame title={m.ob_profile_title()} help={onlineIntent ? m.ob_profile_online_desc() : m.ob_profile_desc()} previewTitle={m.ob_preview_profile()} example preview={<SharedLapPreview name={name.trim() || account?.displayName || ""} />}>
      {onlineIntent && !canMutate && <p role="status" className="text-app-subtext text-app-text-secondary">{m.online_transport_error()}</p>}
      <div className="grid max-w-105 gap-2">
        <Label htmlFor="driver-name" className="text-app-subtext text-app-text">{m.ob_profile_name_label()}</Label>
        <Input
          id="driver-name"
          value={name}
          disabled={saving || (onlineIntent && !canMutate)}
          onChange={(e) => { dirty.current = true; setName(e.target.value); setError(false); }}
          placeholder={account?.displayName ?? m.ob_profile_name_placeholder()}
          className="h-11.5 !rounded-xl border-transparent bg-app-surface px-4 text-app-body dark:bg-app-surface"
        />
        {error && <p role="alert" className="text-app-subtext text-status-danger">{error === "invalid" ? m.ob_profile_name_invalid() : m.ob_profile_save_failed()}</p>}
        {saving && <p role="status" className="text-app-subtext text-app-text-secondary">{m.ob_profile_saving()}</p>}
      </div>
    </StepFrame>
  );
}
