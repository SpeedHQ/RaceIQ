import { useMemo, useSyncExternalStore } from "react";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { FitToViewport } from "@raceiq/client-ui/FitToViewport";
import { TyreCompoundIcon } from "@raceiq/client-ui/TyreCompoundIcon";
import { TireDiagram } from "./tires/TireDiagram";
import { m } from "@raceiq/client-platform/messages";
import { cursorSample, envelopeFrame } from "./spectate-data-frame";
import { useEstimatedSlipAngles } from "./use-estimated-slip-angles";
import type { SpectateController, ReplaySession, SpectateReading } from "@raceiq/lap-replay-contracts";


function CarLayoutSide({ pair, lap, carId, source, reading }: { pair: ReplaySession; lap: ReplaySession["a"]; carId: string | undefined; source: SemanticAnalysisFrame["source"]; reading: SpectateReading | null }) {
  const { sampleTime, envelope } = cursorSample(lap, reading);
  const { slipAngles: estimatedSlipAngles } = useEstimatedSlipAngles(pair, lap, carId, sampleTime);
  const frame: SemanticAnalysisFrame | null = useMemo(() => envelope ? envelopeFrame(envelope, source) : null, [envelope, source]);
  return frame ? <TireDiagram frame={frame} gameId={pair.gameId} readable estimatedSlipAngles={estimatedSlipAngles} suspensionIdle={lap && "suspensionIdle" in lap.replay ? lap.replay.suspensionIdle : null} /> : <p className="p-2 text-app-detail text-app-text-muted">{m.compare_telemetry_unavailable()}</p>;
}

export function SpectateCarPanel({ pair, controller }: { pair: ReplaySession; controller: SpectateController }) { const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
return (
  <div data-testid="spectate-car-panel" className="flex h-full flex-col">
    {[{ side: "A", reading: snapshot.a, lap: pair.comparison.lapA, samples: pair.a, color: pair.b ? "var(--comparison-lap-a)" : "var(--app-accent)" },
      ...(pair.b && pair.comparison.lapB ? [{ side: "B", reading: snapshot.b, lap: pair.comparison.lapB, samples: pair.b, color: "var(--comparison-lap-b)" }] : [])].map(({ side, reading, lap, samples, color }) => {
      const label = "kind" in lap ? "Opponent" : `${m.compare_lap_label()} ${lap.lapNumber}`;
      const layout = <CarLayoutSide pair={pair} lap={samples} carId={lap.carId} source={lap.source} reading={reading} />;
      return (
        <section key={side} aria-label={pair.b ? `${side} — ${label}` : label} className="flex min-h-0 flex-1 flex-col border-app-border not-last:border-b">
          {pair.b && <h3 className="flex items-center gap-2 px-5 pt-2 text-app-detail font-semibold">
            <span><span style={{ color }}>{side}</span> — {label}</span>
            {"tyreCompound" in lap && lap.tyreCompound && <TyreCompoundIcon compound={lap.tyreCompound} />}
          </h3>}
          <div className="min-h-0 flex-1"><FitToViewport maxScale={1.5}><div className="w-max min-w-[330px]">{layout}</div></FitToViewport></div>
        </section>
      );
    })}
  </div>
); }
