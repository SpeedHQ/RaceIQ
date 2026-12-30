import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useEffect, useState } from "react";
import { PillToggle } from "../PillToggle";

export function SpeedSection() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [unitSystem, setUnitSystem] = useState<"metric" | "imperial">(displaySettings.unit);
  const [temperatureUnit, setTemperatureUnit] = useState<"C" | "F">(displaySettings.temperatureUnit);
  const [unitStatus, setUnitStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [unitError, setUnitError] = useState("");
  const tempSettingsJson = JSON.stringify(displaySettings);
  useEffect(() => {
    setUnitSystem(displaySettings.unit);
    setTemperatureUnit(displaySettings.temperatureUnit);
  }, [tempSettingsJson]);
  async function handleUnitSave() {
    setUnitStatus("saving");
    setUnitError("");
    try {
      await saveSettings.mutateAsync({ unit: unitSystem, temperatureUnit });
      setUnitStatus("saved");
      setTimeout(() => setUnitStatus("idle"), 2000);
    } catch (err) {
      setUnitStatus("error");
      setUnitError(err instanceof Error ? err.message : m.label_failed_to_save());
    }
  }
  return (
    <div className="space-y-6">
      <p className="text-app-detail text-app-text-secondary">{m.settings_units_desc()}</p>
      <SettingRow id="unit-system" label={m.settings_units_system_label()}>
        <PillToggle
          ariaLabel={m.settings_units_system_label()}
          value={unitSystem}
          onValueChange={(value) => setUnitSystem(value === "imperial" ? "imperial" : "metric")}
          options={[{ value: "imperial", label: m.settings_units_imperial() }, { value: "metric", label: m.settings_units_metric() }]}
        />
      </SettingRow>
      <SettingRow id="temperature-unit" label={m.label_temperature()} help={m.settings_temperature_desc()}>
        <PillToggle
          ariaLabel={m.label_temperature()}
          value={temperatureUnit}
          onValueChange={(value) => setTemperatureUnit(value === "F" ? "F" : "C")}
          options={[{ value: "F", label: "°F" }, { value: "C", label: "°C" }]}
        />
      </SettingRow>
      <div className="space-y-2">
        <Button className="!rounded-full" onClick={handleUnitSave} disabled={unitStatus === "saving"}>
          {unitStatus === "saving" ? m.common_saving() : unitStatus === "saved" ? m.common_saved() : m.common_save()}
        </Button>
        {unitStatus === "error" && <p className="text-app-detail text-status-danger">{unitError}</p>}
      </div>
    </div>
  );
}
