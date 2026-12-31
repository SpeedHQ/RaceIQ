import { AMS2_POLO_GEOMETRY_DISCLOSURE } from "./spectate-replay";
import { useMemo, useState, useSyncExternalStore } from "react";
import { useEstimatedSlipAngles } from "./use-estimated-slip-angles";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { cursorSample, envelopeFrame } from "./spectate-data-frame";
import { lapFrameCount, readingFrameIndex } from "./spectate-frames";
import { useReplayHost } from "./host";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { SpectateLapTabs } from "./SpectateLapTabs";
import type { SpectateController, SpectateLap, SpectateSnapshot, ReplaySession } from "@raceiq/lap-replay-contracts";

function shownLap(pair: ReplaySession, snapshot: SpectateSnapshot, side: "a" | "b") {
  const { lapA, lapB } = pair.comparison;
  return side === "b" && pair.b
    ? { lap: pair.b, reading: snapshot.b, metadata: lapB ?? lapA }
    : { lap: pair.a, reading: snapshot.a, metadata: lapA };
}

const WEAR_SAMPLES = 60;
/** Tyre wear per second over the samples up to the one before `index`. */
function wearRateAt({ samples }: SpectateLap, index: number) {
  const current = samples[index - 1];
  const previous = samples[Math.max(0, index - 1 - WEAR_SAMPLES)];
  if (!current || !previous || current.run !== previous.run) return null;
  const seconds = current.time - previous.time;
  const wear = current.values["tires.tire-wear"];
  const prior = previous.values["tires.tire-wear"];
  if (seconds <= 0.1 || !Array.isArray(wear) || !Array.isArray(prior)) return null;
  const rates = [0, 1, 2, 3].map((wheel) => typeof wear[wheel] === "number" && typeof prior[wheel] === "number" ? (wear[wheel] - prior[wheel]) / seconds : NaN);
  return rates.every(Number.isFinite) ? { FL: rates[0]!, FR: rates[1]!, RL: rates[2]!, RR: rates[3]! } : null;
}

/** Fuel at the first sample; undefined while the start of the lap is not loaded. */
function startFuelOf({ parts, samples }: SpectateLap): number | undefined {
  if (parts && !parts.source.parts[0]) return undefined;
  const fuel = samples[0]?.values["fuel.fuel"];
  return typeof fuel === "number" ? fuel : undefined;
}

export function SpectateDataPanel({ pair, controller }: { pair: ReplaySession; controller: SpectateController }) { const { DataContent } = useReplayHost(); const units = useUnits(pair.gameId); const [side, setSide] = useState<"a" | "b">("a");
const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
const { lap, reading, metadata } = shownLap(pair, snapshot, side);
const { index: lo, sampleTime, envelope } = cursorSample(lap, reading);
const currentFrame = useMemo<SemanticAnalysisFrame | null>(() => envelope ? envelopeFrame(envelope, metadata.source) : null, [envelope, metadata.source]);
const wearRate = useMemo(() => wearRateAt(lap, lo), [lap, lo]);
const envelopeIndex = envelope ? readingFrameIndex(lap, { frame: envelope, frameIndex: reading?.frameIndex ?? lap.samples[lo - 1]?.frameIndex }) : -1;
const { slipAngles: estimatedSlipAngles, geometry } = useEstimatedSlipAngles(pair, lap, metadata.carId, sampleTime);
const angleDisclosure = geometry?.estimated ? AMS2_POLO_GEOMETRY_DISCLOSURE : undefined;
const content = <>
  {!currentFrame && <p role="status" className="p-3 text-app-detail text-app-text-muted">{snapshot.waiting ? m.spectate_part_loading() : m.spectate_replay_unavailable()}</p>}
  <DataContent key={side} units={units} currentFrame={currentFrame} packetNumber={pair.b ? envelope?.sequence ?? 0 : envelopeIndex + 1} startFuel={startFuelOf(lap)} gameId={pair.gameId} wearRate={currentFrame ? wearRate : null} estimatedSlipAngles={estimatedSlipAngles} angleDisclosure={angleDisclosure} />
  </>;
return <div className="[&_.font-mono]:font-sans [&_.font-mono]:tabular-nums" data-spectate-data-side={pair.b ? side : "a"} data-packet-number={envelopeIndex + 1} data-packet-count={lapFrameCount(lap)}>
  {pair.b ? <SpectateLapTabs side={side} onSideChange={setSide}>{content}</SpectateLapTabs> : content}
</div>;
}
