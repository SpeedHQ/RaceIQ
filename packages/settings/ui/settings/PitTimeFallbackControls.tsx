import { useEffect, useMemo, useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";

type PitFallbackKey = "pitLaneLossSeconds" | "pitServiceBaseSeconds" | "pitFuelSecondsPerUnit" | "pitTyreChangeSeconds" | "pitEnergySecondsPerFraction" | "pitRepairSeconds";
type PitFallbackValues = Record<PitFallbackKey, string>;

function numberText(value: number | null | undefined) {
  return value != null && Number.isFinite(value) ? String(value) : "";
}

function parsedFallbacks(values: PitFallbackValues): Partial<Record<PitFallbackKey, number | null>> | null {
  const result: Partial<Record<PitFallbackKey, number | null>> = {};
  for (const key of Object.keys(values) as PitFallbackKey[]) {
    const text = values[key].trim();
    if (text === "") {
      if (key !== "pitRepairSeconds") return null;
      result[key] = null;
      continue;
    }
    if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
    const parsed = Number(text);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    result[key] = parsed;
  }
  return result;
}

export function PitTimeFallbackControls() {
  const { displaySettings, settingsLoaded } = useSettings();
  const saveSettings = useSaveSettings();
  const [draft, setDraft] = useState<PitFallbackValues>({
    pitLaneLossSeconds: "", pitServiceBaseSeconds: "", pitFuelSecondsPerUnit: "", pitTyreChangeSeconds: "", pitEnergySecondsPerFraction: "", pitRepairSeconds: "",
  });
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const fields = useMemo(() => {
    const keys: PitFallbackKey[] = ["pitLaneLossSeconds", "pitServiceBaseSeconds", "pitFuelSecondsPerUnit", "pitTyreChangeSeconds", "pitEnergySecondsPerFraction", "pitRepairSeconds"];
    return keys.map((key) => ({
      key,
      label: key === "pitLaneLossSeconds" ? m.pit_fallback_lane_loss()
        : key === "pitServiceBaseSeconds" ? m.pit_fallback_service_base()
          : key === "pitFuelSecondsPerUnit" ? m.pit_fallback_fuel_unit()
            : key === "pitTyreChangeSeconds" ? m.pit_fallback_tyre_change()
              : key === "pitEnergySecondsPerFraction" ? m.pit_fallback_energy_fraction() : m.pit_fallback_repair_seconds(),
    }));
  }, []);

  useEffect(() => {
    if (!settingsLoaded || dirty) return;
    setDraft({
      pitLaneLossSeconds: numberText(displaySettings.pitLaneLossSeconds),
      pitServiceBaseSeconds: numberText(displaySettings.pitServiceBaseSeconds),
      pitFuelSecondsPerUnit: numberText(displaySettings.pitFuelSecondsPerUnit),
      pitTyreChangeSeconds: numberText(displaySettings.pitTyreChangeSeconds),
      pitEnergySecondsPerFraction: numberText(displaySettings.pitEnergySecondsPerFraction),
      pitRepairSeconds: numberText(displaySettings.pitRepairSeconds),
    });
  }, [dirty, displaySettings.pitLaneLossSeconds, displaySettings.pitServiceBaseSeconds, displaySettings.pitFuelSecondsPerUnit, displaySettings.pitTyreChangeSeconds, displaySettings.pitEnergySecondsPerFraction, displaySettings.pitRepairSeconds, settingsLoaded]);

  const parsed = parsedFallbacks(draft);
  const invalid = parsed == null;
  const locked = !settingsLoaded || saveSettings.isPending;
  function change(key: PitFallbackKey, value: string) {
    setDirty(true);
    setError(false);
    setSaved(false);
    setDraft((current) => ({ ...current, [key]: value }));
  }
  async function save() {
    if (invalid || parsed == null) return;
    setError(false);
    setSaved(false);
    try {
      await saveSettings.mutateAsync(parsed as Record<string, unknown>);
      setDirty(false);
      setSaved(true);
    } catch {
      setError(true);
    }
  }

  return <SettingGroup title={m.pit_fallback_title()} description={m.pit_fallback_desc()}>
    {fields.map(({ key, label }) => <SettingRow key={key} id={key} htmlFor={`pit-fallback-${key}`} label={label}>
      <Input id={`pit-fallback-${key}`} type="text" inputMode="decimal" disabled={locked} value={draft[key]} onChange={(event) => change(key, event.target.value)} className="w-24 tabular-nums" />
    </SettingRow>)}
    {invalid && <p role="alert" className="text-app-detail text-status-danger">{m.pit_fallback_invalid()}</p>}
    {error && <p role="alert" className="text-app-detail text-status-danger">{m.pit_fallback_save_failed()}</p>}
    {saved && <p role="status" className="text-app-detail text-app-text-secondary">{m.pit_fallback_saved()}</p>}
    <Button type="button" className="!rounded-full" disabled={locked || invalid || !dirty} onClick={() => void save()}>{saveSettings.isPending ? m.common_saving() : m.pit_fallback_save()}</Button>
  </SettingGroup>;
}
