import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { CarDamageSection, type CarDamageLabels } from "../telemetry/CarDamageSection";

const DEFAULT_LABELS: CarDamageLabels = {
  title: "Damage",
  allClear: "All Clear",
};

export function F1CarDamageSection({
  damage,
  labels = DEFAULT_LABELS,
}: {
  damage: LiveTelemetryView["damage"];
  labels?: Readonly<CarDamageLabels>;
}) {
  return <CarDamageSection damage={{ variant: "open-wheel", ...damage }} labels={labels} />;
}
