import { useEffect, useRef, useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { SetupStageProps } from "@raceiq/setups/ui";
import { createSetupStage, type SetupStage, type StandInReason } from "./setup-stage-scene";

const standInText: Record<StandInReason, () => string> = {
  missing: m.setup_editor_car_missing,
  failed: m.setup_editor_car_failed,
  "no-car": m.setup_editor_pick_car,
};

/** 3D car for the setup editor: the bundled body, or the installed game's own model with a labelled stand-in when that cannot load. */
export function SetupCarStage({ carId, carSource, parts, partCanvas }: SetupStageProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const leadRef = useRef<SVGPathElement>(null);
  const dotRef = useRef<SVGCircleElement>(null);
  const [stage, setStage] = useState<SetupStage | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const shownCar = carSource.kind === "installed" ? carId : null;
  useEffect(() => {
    let cancelled = false;
    let created: SetupStage | null = null;
    setFailed(false);
    createSetupStage(hostRef.current!, leadRef.current!, dotRef.current!, shownCar, carSource, () => cancelled).then(
      (next) => {
        created = next;
        if (next) setStage(next);
      },
      () => { if (!cancelled) setFailed(true); },
    );
    return () => {
      cancelled = true;
      created?.dispose();
      setStage(null);
    };
  }, [shownCar, carSource, attempt]);

  const key = parts.join();
  useEffect(() => {
    stage?.highlight(parts, partCanvas);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, key, partCanvas]);

  const standIn = stage?.standIn;
  const retry = <Button type="button" variant="app-outline" size="app-sm" onClick={() => setAttempt((count) => count + 1)}>{m.label_retry()}</Button>;

  return (
    <div className="relative h-full w-full" data-testid="setup-car-stage" data-parts={key} data-ready={stage ? "" : undefined}>
      <div ref={hostRef} className="absolute inset-0" />
      <svg aria-hidden="true" className={`pointer-events-none absolute inset-0 h-full w-full ${stage ? "" : "hidden"}`}>
        <path ref={leadRef} stroke="var(--app-text-secondary)" strokeWidth={1.3} fill="var(--app-text)" />
        <circle ref={dotRef} r={4} fill="var(--app-text)" />
      </svg>
      {standIn && (
        <div className="absolute top-3 right-3 left-3 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-right text-app-detail text-app-text-muted">
          <p role="status">{standInText[standIn]()} {m.setup_editor_generic_car()}</p>
          {standIn === "failed" && retry}
        </div>
      )}
      {failed && (
        <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-app-body text-app-text-muted">
          <p>{m.setup_editor_car_failed()}</p>
          {retry}
        </div>
      )}
    </div>
  );
}
