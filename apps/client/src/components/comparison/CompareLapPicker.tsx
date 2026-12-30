import { Popover } from "@base-ui/react/popover";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { type ReactNode, useRef, useState } from "react";
import { ComparisonLapSelect } from "./ComparisonLapSelect";

export interface LapSide {
  lap: LapMeta | null;
  cars: string[];
  carNames: Map<string, string>;
  carId: string | null;
  lapId: number | null;
  laps: LapMeta[];
  onCarChange: (id: string | null) => void;
  onLapChange: (id: number | null) => void;
}

export const LAP_SIDES = {
  a: { badge: "A", badgeClass: "bg-comparison-lap-a", label: () => m.compare_lap_a(), carLabel: () => m.compare_car_a() },
  b: { badge: "B", badgeClass: "bg-comparison-lap-b", label: () => m.compare_lap_b(), carLabel: () => m.compare_car_b() },
} as const;

export const lapSideCarName = ({ carId, carNames }: Pick<LapSide, "carId" | "carNames">) => (carId ? carNames.get(carId) : undefined);

function CarAndLapFields({ side, cars, carNames, carId, lapId, laps, onCarChange, onLapChange }: LapSide & { side: "a" | "b" }) {
  const carLabel = LAP_SIDES[side].carLabel();
  const lapLabel = LAP_SIDES[side].label();
  return (
    <div className="grid min-w-0 gap-2">
      <div className="min-w-0">
        <label htmlFor={`pick-car-${side}`} className="mb-1 block text-app-caption font-normal text-app-text-muted">{carLabel}</label>
        <SearchSelect id={`pick-car-${side}`} ariaLabel={carLabel} value={carId ?? ""}
          onChange={(id) => onCarChange(id || null)}
          options={cars.map((id) => ({ value: id, label: carNames.get(id) || `${m.compare_car_fallback()} ${id}` }))}
          placeholder={m.compare_search_cars()} className="h-7 w-full [&_input]:text-app-compact" />
      </div>
      <div className="min-w-0">
        <label htmlFor={`pick-lap-${side}`} className="mb-1 block text-app-caption font-normal text-app-text-muted">{lapLabel}</label>
        <ComparisonLapSelect id={`pick-lap-${side}`} label={lapLabel} lapId={lapId}
          onChange={onLapChange} laps={laps} disabled={!carId} className="h-7 w-full [&_input]:text-app-compact" />
      </div>
    </div>
  );
}

/** A button showing `trigger` that opens the choice of the car and lap of one side. */
export function CompareLapPicker({ side, trigger, triggerClass, children, ...picker }: LapSide & {
  side: "a" | "b";
  trigger: ReactNode;
  triggerClass: string;
  /** Shown above the choice of car and lap. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const anchor = () => triggerRef.current?.querySelector("[data-lap-picker-anchor]") ?? triggerRef.current;
  const label = LAP_SIDES[side].label();
  const { lap } = picker;
  const carName = lapSideCarName(picker);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger ref={triggerRef} aria-label={[label, lap && `${m.compare_lap_label()} ${lap.lapNumber}`, lap && formatLapTime(lap.lapTime), carName].filter(Boolean).join(" · ")} title={carName} className={triggerClass}>
        {trigger}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner anchor={anchor} align="start" sideOffset={6} collisionPadding={8} className="isolate z-50 outline-none">
          <Popover.Popup aria-label={label} className="grid w-80 max-w-[calc(100vw-2rem)] gap-3 rounded-[14px] border border-app-border-input bg-app-card-raised p-4 text-app-text outline-none">
            {children}
            <CarAndLapFields {...picker} side={side} onLapChange={(id) => {
              picker.onLapChange(id);
              if (id != null) setOpen(false);
            }} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
