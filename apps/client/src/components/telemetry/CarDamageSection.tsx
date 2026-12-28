import { isUndamaged, type CarDamage } from "@raceiq/frontend-pure/car-damage";
import { CarDamageDiagram } from "@raceiq/client-ui/car-damage-diagram";

export interface CarDamageLabels {
  title: string;
  allClear: string;
}

export function CarDamageSection({ damage, labels }: { damage: CarDamage; labels: Readonly<CarDamageLabels> }) {
  return (
    <div className="border-b border-app-border">
      <div className="h-8 px-2 border-b border-app-border flex items-center justify-between">
        <h2 className="text-xs font-semibold text-app-text-muted uppercase tracking-wider">{labels.title}</h2>
        {isUndamaged(damage) && <span className="text-xs text-status-success">{labels.allClear}</span>}
      </div>
      <CarDamageDiagram damage={damage} className="mx-auto w-full max-w-sm px-1 pt-1" />
    </div>
  );
}
