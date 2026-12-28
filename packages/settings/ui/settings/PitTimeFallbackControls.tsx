import { useEffect, useMemo, useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { Label } from "@raceiq/client-ui/label";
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

  return <div className="mt-4 max-w-xl space-y-3 rounded border border-app-border-input bg-app-surface p-3">
    <div>
      <h3 className="text-sm font-semibold text-app-text">{m.pit_fallback_title()}</h3>
      <p className="mt-1 text-xs text-app-text-muted">{m.pit_fallback_desc()}</p>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map(({ key, label }) => <div key={key} className="min-w-0">
        <Label htmlFor={`pit-fallback-${key}`} className="text-xs text-app-text-secondary">{label}</Label>
        <Input id={`pit-fallback-${key}`} aria-label={label} type="text" inputMode="decimal" disabled={locked} value={draft[key]} onChange={(event) => change(key, event.target.value)} className="mt-1 h-9 w-full" />
      </div>)}
    </div>
    {invalid && <p role="alert" className="text-xs text-status-danger">{m.pit_fallback_invalid()}</p>}
    {error && <p role="alert" className="text-xs text-status-danger">{m.pit_fallback_save_failed()}</p>}
    {saved && <p role="status" className="text-xs text-app-text-muted">{m.pit_fallback_saved()}</p>}
    <div className="flex justify-end">
      <Button type="button" variant="app-primary" size="app-sm" disabled={locked || invalid || !dirty} onClick={() => void save()}>{saveSettings.isPending ? m.common_saving() : m.pit_fallback_save()}</Button>
    </div>
  </div>;
}
