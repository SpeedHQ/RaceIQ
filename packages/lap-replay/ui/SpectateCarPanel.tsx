import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { useMessages, useReplayHost } from "./host"
import { TireDiagram } from "./host"
import { cursorSample, envelopeFrame } from "./spectate-data-frame";
import { estimateWheelSlipAngles, resolveWheelSlipGeometry } from "./spectate-replay";
import type { SpectateController, ReplaySession, SpectateReading } from "../contracts/spectate";

/** Same estimate the data panel uses, so the car layout and the panel read identical tire status. */
function useEstimatedSlipAngles(pair: ReplaySession, lap: ReplaySession["a"], carId: string | undefined, sampleTime: number | undefined) {
  const { models } = useReplayHost();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (pair.gameId !== "ams2") return;
    let active = true;
    setReady(false);
    void models.loadCarModelConfigs().then(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, [models, pair.gameId]);
  const selection = pair.gameId === "ams2" && ready ? models.resolveCarModelSelection(pair.gameId, carId) : undefined;
  const geometry = resolveWheelSlipGeometry(pair.gameId, carId, selection?.label === "exact" && selection.model.hasModel ? selection.model : undefined);
  return sampleTime !== undefined && geometry ? estimateWheelSlipAngles(lap, sampleTime, geometry.model) : undefined;
}

function CarLayoutSide({ pair, lap, carId, source, reading }: { pair: ReplaySession; lap: ReplaySession["a"]; carId: string | undefined; source: SemanticAnalysisFrame["source"]; reading: SpectateReading | null }) {
  const m = useMessages();
  const { sampleTime, envelope } = cursorSample(lap, reading);
  const estimatedSlipAngles = useEstimatedSlipAngles(pair, lap, carId, sampleTime);
  const frame: SemanticAnalysisFrame | null = useMemo(() => envelope ? envelopeFrame(envelope, source) : null, [envelope, source]);
  return frame ? <TireDiagram frame={frame} gameId={pair.gameId} readable estimatedSlipAngles={estimatedSlipAngles} /> : <p className="p-2 text-app-detail text-app-text-muted">{m.compare_telemetry_unavailable()}</p>;
}

export function SpectateCarPanel({ pair, controller }: { pair: ReplaySession; controller: SpectateController }) { const m = useMessages(); const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
return (
  <div data-testid="spectate-car-panel" className="h-full overflow-y-auto">
    {[{ side: "A", reading: snapshot.a, lap: pair.comparison.lapA, samples: pair.a, color: pair.b ? "var(--comparison-lap-a)" : "var(--app-accent)" },
      ...(pair.b && pair.comparison.lapB ? [{ side: "B", reading: snapshot.b, lap: pair.comparison.lapB, samples: pair.b, color: "var(--comparison-lap-b)" }] : [])].map(({ side, reading, lap, samples, color }) => {
      const label = "kind" in lap ? "Opponent" : `${m.compare_lap_label()} ${lap.lapNumber}`;
      return (
        <section key={side} aria-label={pair.b ? `${side} — ${label}` : label} className="border-b border-app-border last:border-b-0">
          <h3 className="sticky top-0 z-10 border-b border-app-border border-l-2 bg-app-bg px-3 py-2 text-app-label font-semibold" style={{ borderLeftColor: color }}>
            {pair.b && <><span style={{ color }}>{side}</span> — </>}{label}
          </h3>
          <div className="overflow-x-auto p-2">
            <CarLayoutSide pair={pair} lap={samples} carId={lap.carId} source={lap.source} reading={reading} />
          </div>
        </section>
      );
    })}
  </div>
); }
