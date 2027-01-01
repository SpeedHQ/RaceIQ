import { useRef, type PointerEvent } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { LoadingIndicator } from "@raceiq/client-ui/loading-indicator";
import { PAINT_SIDES, type PaintSide } from "../contracts";
import { SIDE_LABELS } from "./labels";
import type { CarStageHandle } from "./useCarStage";

/** A pointer that moved further than this turned the car instead of pointing at it. */
const CLICK_REACH_PX = 5;

const STATUS_TEXT = {
  none: m.paint_shop_pick_car, missing: m.paint_shop_car_missing, unsupported: m.paint_shop_car_unsupported, failed: m.paint_shop_car_failed,
};

interface CarStageViewProps {
  car: CarStageHandle;
  onLook(side: PaintSide): void;
  /** The driver clicked the stage without turning the car. */
  onPoint(at: { clientX: number; clientY: number }): void;
}

export function CarStageView({ car, onLook, onPoint }: CarStageViewProps) {
  const pressed = useRef<{ x: number; y: number }>(undefined);
  const press = ({ isPrimary, button, clientX, clientY }: PointerEvent) => {
    pressed.current = isPrimary && button === 0 ? { x: clientX, y: clientY } : undefined;
  };
  const release = ({ clientX, clientY }: PointerEvent) => {
    const from = pressed.current;
    pressed.current = undefined;
    if (from && Math.hypot(clientX - from.x, clientY - from.y) <= CLICK_REACH_PX) onPoint({ clientX, clientY });
  };
  return (
    <section aria-label={m.paint_shop_car_view()} className="min-w-0 space-y-2">
      <div className="relative h-[46dvh] min-h-64 overflow-hidden rounded-app-card bg-app-card @4xl/paint-shop:h-[calc(100dvh-16rem)]">
        <div ref={car.setHost} data-testid="paint-stage" data-status={car.status} onPointerDown={press} onPointerUp={release} className="absolute inset-0 touch-none" />
        {car.status === "loading" && <div className="pointer-events-none absolute inset-0 grid place-items-center"><LoadingIndicator label={m.paint_shop_car_loading()} /></div>}
        {car.status !== "loading" && car.status !== "ready" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <p role="status" className="max-w-prose text-app-body text-app-text-secondary">{STATUS_TEXT[car.status]()}</p>
            {(car.status === "missing" || car.status === "failed") && <Button variant="app-outline" size="app-lg" onClick={car.retry}>{m.label_retry()}</Button>}
          </div>
        )}
      </div>
      <div role="group" aria-label={m.paint_shop_views()} className="flex flex-wrap justify-center gap-1.5">
        {PAINT_SIDES.map((side) => <Button key={side} variant="app-outline" size="app-md" disabled={car.status !== "ready"} onClick={() => onLook(side)}>{SIDE_LABELS[side]()}</Button>)}
      </div>
    </section>
  );
}
