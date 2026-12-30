import { m } from "@raceiq/client-platform/messages";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { getWheelStyle } from "@raceiq/client-platform/settings/settings-storage";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useState } from "react";
import { PillToggle } from "../../settings/PillToggle";
import { ChoiceCards } from "../ChoiceCards";
import { ExampleDash } from "../DashPreview";
import { StepFrame } from "../StepFrame";

export function UnitsStep() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [unitSystem, setUnitSystem] = useState<"metric" | "imperial">(displaySettings.unit);
  const [temperatureUnit, setTemperatureUnit] = useState<"C" | "F">(displaySettings.temperatureUnit);
  async function saveUnitSettings(next: { unit?: "metric" | "imperial"; temperatureUnit?: "C" | "F" }) {
    try {
      await saveSettings.mutateAsync({ unit: next.unit ?? unitSystem, temperatureUnit: next.temperatureUnit ?? temperatureUnit });
    } catch {
      /* silent */
    }
  }
  async function selectUnit(unit: "metric" | "imperial") {
    setUnitSystem(unit);
    await saveUnitSettings({ unit });
  }
  async function selectTemperatureUnit(next: "C" | "F") {
    setTemperatureUnit(next);
    await saveUnitSettings({ temperatureUnit: next });
  }
  return (
    <StepFrame
      title={m.ob_units_title()}
      help={m.ob_units_desc()}
      previewTitle={m.ob_welcome_feature_live()}
      example
      preview={<ExampleDash unit={unitSystem} temperatureUnit={temperatureUnit} wheel={getWheelStyle()} />}
    >
      <ChoiceCards
        ariaLabel={m.label_units()}
        value={unitSystem}
        onValueChange={(unit) => void selectUnit(unit === "imperial" ? "imperial" : "metric")}
        options={[{ value: "imperial", label: m.ob_units_imperial(), detail: "mph, ft, lb" }, { value: "metric", label: m.ob_units_metric(), detail: "km/h, m, kg" }]}
      />
      <SettingRow id="onboarding-temperature" label={m.label_temperature()} help={m.ob_units_temperature_desc()}>
        <PillToggle
          ariaLabel={m.label_temperature()}
          value={temperatureUnit}
          onValueChange={(unit) => void selectTemperatureUnit(unit === "F" ? "F" : "C")}
          options={[{ value: "F", label: "°F" }, { value: "C", label: "°C" }]}
        />
      </SettingRow>
    </StepFrame>
  );
}
