import { isUndamaged, type CarDamage } from "@raceiq/frontend-pure/car-damage";
import { CarDamageDiagram } from "@raceiq/client-ui/car-damage-diagram";
import { LiveCard } from "../live/LiveCard";

export interface CarDamageLabels {
  title: string;
  allClear: string;
}

export function CarDamageSection({ damage, labels }: { damage: CarDamage; labels: Readonly<CarDamageLabels> }) {
  return (
    <LiveCard title={labels.title} action={isUndamaged(damage) && <span className="text-app-subtext text-status-success">{labels.allClear}</span>}>
      <CarDamageDiagram damage={damage} className="mx-auto w-full max-w-sm" />
    </LiveCard>
  );
}
