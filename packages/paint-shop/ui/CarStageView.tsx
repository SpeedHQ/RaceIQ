import { useId, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { LoadingIndicator } from "@raceiq/client-ui/loading-indicator";
import type { CarStageHandle } from "./useCarStage";

/** A pointer that moved further than this turned the car instead of pointing at it. */
const CLICK_REACH_PX = 5;
const TURN_STEP = Math.PI / 24;
const KEY_TURNS: Record<string, [left: number, up: number] | undefined> = {
  ArrowLeft: [TURN_STEP, 0], ArrowRight: [-TURN_STEP, 0], ArrowUp: [0, TURN_STEP], ArrowDown: [0, -TURN_STEP],
};

const STATUS_TEXT = {
  missing: m.paint_shop_car_missing, unsupported: m.paint_shop_car_unsupported, failed: m.paint_shop_car_failed,
};

interface CarStageViewProps {
  car: CarStageHandle;
  /** The driver clicked the stage without turning the car. */
  onPoint(at: { clientX: number; clientY: number }): void;
}

export function CarStageView({ car, onPoint }: CarStageViewProps) {
  const hintId = useId();
  const ready = car.status === "ready";
  const pressed = useRef<{ x: number; y: number }>(undefined);
  const press = ({ isPrimary, button, clientX, clientY }: PointerEvent) => {
    pressed.current = isPrimary && button === 0 ? { x: clientX, y: clientY } : undefined;
  };
  const move = ({ clientX, clientY }: PointerEvent) => {
    const from = pressed.current;
    if (from && Math.hypot(clientX - from.x, clientY - from.y) > CLICK_REACH_PX) pressed.current = undefined;
  };
  const release = ({ clientX, clientY }: PointerEvent) => {
    if (pressed.current) onPoint({ clientX, clientY });
    pressed.current = undefined;
  };
  const turn = (event: KeyboardEvent) => {
    const step = KEY_TURNS[event.key];
    if (!step || !car.stage || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    car.stage.turn(...step);
  };
  return (
    <div className="relative h-[46dvh] min-h-64 overflow-hidden rounded-app-card bg-app-card @4xl/paint-shop:h-[calc(100dvh-16rem)]">
      <div
        ref={car.setHost}
        data-testid="paint-stage"
        data-status={car.status}
        role="application"
        aria-label={m.paint_shop_car_view()}
        aria-describedby={ready ? hintId : undefined}
        tabIndex={ready ? 0 : undefined}
        onKeyDown={turn}
        onPointerDown={press}
        onPointerMove={move}
        onPointerCancel={() => { pressed.current = undefined; }}
        onPointerUp={release}
        className={`absolute inset-0 touch-none outline-app-accent focus-visible:outline-2 focus-visible:-outline-offset-2 ${ready ? "cursor-grab active:cursor-grabbing" : ""}`}
      />
      {ready && <p id={hintId} className="pointer-events-none absolute inset-x-0 bottom-3 px-3 text-center text-app-label text-app-text-muted select-none">{m.paint_shop_rotate_hint()}</p>}
      {car.status === "loading" && <div className="pointer-events-none absolute inset-0 grid place-items-center"><LoadingIndicator label={m.paint_shop_car_loading()} /></div>}
      {car.status !== "loading" && car.status !== "ready" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
          <p role="status" className="max-w-prose text-app-body text-app-text-secondary">{STATUS_TEXT[car.status]()}</p>
          {(car.status === "missing" || car.status === "failed") && <Button variant="app-outline" size="app-lg" onClick={car.retry}>{m.label_retry()}</Button>}
        </div>
      )}
    </div>
  );
}
