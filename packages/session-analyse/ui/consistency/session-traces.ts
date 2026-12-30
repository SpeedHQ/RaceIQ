import { decodeAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { AlignedLapSet, AlignedLapTrace, EncodedAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import { errorFromResponse } from "@raceiq/client-platform/rpc/rpc-error";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { UNRECORDED_S } from "../time-loss/loss-parts";

/** The channels of a lap this page reads. */
export type SessionTrace = Pick<AlignedLapTrace, "lapId" | "lapNumber" | "lapTime" | "elapsedTimeS" | "speedMps" | "throttle" | "brake" | "gear" | "positionX" | "positionZ" | "latG" | "longG" | "balanceDeg" | "fuel" | "tireWear">;

/** Laps on one distance grid, the reference lap first. */
export interface SessionTraces {
  distanceMeters: Float32Array;
  stepMeters: number;
  laps: SessionTrace[];
}

type Values = Float32Array | null;
/** Builds one channel of a new trace; running channels only ever add up or run down over a lap. */
type BuildChannel = (of: (lap: SessionTrace) => Values, running: boolean) => Values;

export function buildTrace(identity: Pick<SessionTrace, "lapId" | "lapNumber" | "lapTime" | "gear">, build: BuildChannel): SessionTrace {
  const value = (of: (lap: SessionTrace) => Values) => build(of, false);
  const running = (of: (lap: SessionTrace) => Values) => build(of, true);
  const wheel = (name: "FL" | "FR" | "RL" | "RR") => running((lap) => lap.tireWear?.[name] ?? null);
  const FL = wheel("FL"), FR = wheel("FR"), RL = wheel("RL"), RR = wheel("RR");
  return {
    ...identity,
    elapsedTimeS: running((lap) => lap.elapsedTimeS)!,
    speedMps: value((lap) => lap.speedMps)!,
    throttle: value((lap) => lap.throttle)!,
    brake: value((lap) => lap.brake)!,
    positionX: value((lap) => lap.positionX)!,
    positionZ: value((lap) => lap.positionZ)!,
    latG: value((lap) => lap.latG),
    longG: value((lap) => lap.longG),
    balanceDeg: value((lap) => lap.balanceDeg),
    fuel: running((lap) => lap.fuel)!,
    tireWear: FL && FR && RL && RR ? { FL, FR, RL, RR } : null,
  };
}

function stretch(values: ArrayLike<number>, length: number): Float32Array {
  if (values.length === length) return Float32Array.from(values);
  const ratio = (values.length - 1) / (length - 1);
  return Float32Array.from({ length }, (_, i) => {
    const at = i * ratio;
    const low = Math.min(values.length - 1, Math.floor(at)), high = Math.min(values.length - 1, low + 1);
    return values[low]! + (values[high]! - values[low]!) * (at - low);
  });
}

const stretchLap = (lap: AlignedLapTrace, length: number): SessionTrace =>
  buildTrace(
    { lapId: lap.lapId, lapNumber: lap.lapNumber, lapTime: lap.lapTime, gear: Uint8Array.from({ length }, (_, i) => lap.gear[Math.round((i * (lap.gear.length - 1)) / (length - 1))]!) },
    (of) => { const values = of(lap); return values && stretch(values, length); },
  );

/**
 * The lap's clock on the reference lap's grid. A gap to the official lap times under `UNRECORDED_S` comes from
 * samples just beside the line, so it is spread over the lap; a larger one is time nobody recorded and stays out.
 */
function clockOnGrid(lap: AlignedLapTrace, pairedReference: AlignedLapTrace, reference: SessionTrace): Float32Array {
  const length = reference.elapsedTimeS.length;
  const gap = stretch(lap.elapsedTimeS.map((time, i) => time - pairedReference.elapsedTimeS[i]!), length);
  const missing = lap.lapTime - pairedReference.lapTime - (gap[length - 1]! - gap[0]!);
  const spread = Math.abs(missing) < UNRECORDED_S ? missing : 0;
  return gap.map((seconds, i) => reference.elapsedTimeS[i]! - reference.elapsedTimeS[0]! + seconds - gap[0]! + (spread * i) / (length - 1));
}

const lapIn = (set: AlignedLapSet, lapId: number) => {
  const lap = set.laps.find((candidate) => candidate.lapId === lapId);
  if (!lap || set.distanceMeters.length < 3) throw Object.assign(new Error(`Lap ${lapId} has no aligned telemetry`), { status: 404 });
  return lap;
};

type FetchPair = (lapId: number, referenceId: number) => Promise<AlignedLapSet>;

const PAIRS_AT_ONCE = 4;
/** Laps tried as the reference before the page gives up on a session with broken recordings. */
const MAX_REFERENCES = 3;
const LAP_FAULTS = [400, 404, 409, 422];

const isLapFault = (error: unknown) => LAP_FAULTS.includes((error as { status?: number }).status ?? 0);

async function loadAgainst(reference: LapMeta, others: readonly LapMeta[], fetchPair: FetchPair) {
  let traces: SessionTraces | undefined;
  const failures: unknown[] = [];
  const queue = [...others];
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      try {
        const set = await fetchPair(next.id, reference.id);
        const lap = lapIn(set, next.id), paired = lapIn(set, reference.id);
        traces ??= { distanceMeters: set.distanceMeters, stepMeters: set.stepMeters, laps: [stretchLap(paired, set.distanceMeters.length)] };
        const first = traces.laps[0]!;
        traces.laps.push({ ...stretchLap(lap, first.speedMps.length), elapsedTimeS: clockOnGrid(lap, paired, first) });
      } catch (error) {
        failures.push(error);
      }
    }
  };
  await Promise.all(Array.from({ length: PAIRS_AT_ONCE }, work));
  return { traces, failures };
}

/**
 * Telemetry of the laps, given best first. Each lap is requested with the reference lap alone: one broken recording
 * then costs one lap, and no single response is large enough to freeze the page.
 */
export async function loadSessionTraces(laps: readonly LapMeta[], fetchPair: FetchPair): Promise<SessionTraces> {
  let failure: unknown = new Error("Fewer than two laps have telemetry");
  for (const [index, reference] of laps.slice(0, MAX_REFERENCES).entries()) {
    const { traces, failures } = await loadAgainst(reference, laps.slice(index + 1), fetchPair);
    if (traces) return traces;
    if (failures.length) failure = failures[0];
    if (!failures.every(isLapFault)) break;
  }
  throw failure;
}

async function fetchAlignedPair(lapId: number, referenceId: number): Promise<AlignedLapSet> {
  const response = await client.api.laps["aligned-telemetry"].$post({ json: { ids: [lapId, referenceId], step: 1 } });
  if (!response.ok) throw await errorFromResponse(response);
  return decodeAlignedLapSet((await response.json()) as EncodedAlignedLapSet);
}

export function useSessionTraces(laps: readonly LapMeta[]) {
  const ready = useMemo(() => laps.filter((lap) => lap.processing.state === "ready"), [laps]);
  return useQuery({
    queryKey: ["consistency-traces", ready.map(({ id }) => id)],
    queryFn: () => loadSessionTraces(ready, fetchAlignedPair),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 30 * 60 * 1000,
  });
}
