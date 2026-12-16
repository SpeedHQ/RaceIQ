import { isUndamaged } from "@/lib/car-damage";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { CarDamageDiagram } from "../telemetry/CarDamageDiagram";

export interface F1CarDamageLabels {
  title: string;
  allClear: string;
}

const DEFAULT_LABELS: F1CarDamageLabels = {
  title: "Damage",
  allClear: "All Clear",
};

export function F1CarDamageSection({
  damage,
  labels = DEFAULT_LABELS,
}: {
  damage: LiveTelemetryView["damage"];
  labels?: Readonly<F1CarDamageLabels>;
}) {
  const carDamage = { variant: "open-wheel", ...damage } as const;

  return (
    <div className="border-b border-app-border">
      <div className="h-8 px-2 border-b border-app-border flex items-center justify-between">
        <h2 className="text-xs font-semibold text-app-text-muted uppercase tracking-wider">{labels.title}</h2>
        {isUndamaged(carDamage) && <span className="text-xs text-status-success">{labels.allClear}</span>}
      </div>
      <CarDamageDiagram damage={carDamage} className="mx-auto w-full max-w-sm px-1 pt-1" />
    </div>
  );
}
