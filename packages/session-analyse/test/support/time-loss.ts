import { screen, within } from "@raceiq/test-dom";
import { encodeAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { alignedLaps, lapMeta, sessionRoutes } from "./review-page";

const CORNERS = [
  { index: 0, label: "T1", distanceStart: 0.1, distanceEnd: 0.3 },
  { index: 1, label: "T2", distanceStart: 0.4, distanceEnd: 0.6 },
  { index: 2, label: "T3", distanceStart: 0.7, distanceEnd: 0.9 },
];
/** Lap 101 is the fastest; 102 loses one second to it and 103 two seconds. */
export const LAPS = [101, 102, 103].map((id) => lapMeta(id, { gameId: "acc" }));

/** How much of a lap's loss has built up at each of the 11 points: a tenth in T1, six tenths in T2, the rest in T3. */
const LOSS_SO_FAR = [0, 0, 0, 0.1, 0.1, 0.4, 0.7, 0.7, 0.7, 1, 1];

/** `lossSoFar` gives a lap its own loss at each point, in seconds. */
function timedLaps(laps: LapMeta[], lossSoFar: Record<number, number[]> = {}) {
  const set = alignedLaps(laps);
  return { ...set, laps: set.laps.map((lap) => ({ ...lap, elapsedTimeS: Float32Array.from(LOSS_SO_FAR, (share, index) => index * 9.1 + (lossSoFar[lap.lapId]?.[index] ?? (lap.lapTime - 91) * share)) })) };
}

export const alignedAnswer = (laps: LapMeta[] = LAPS, lossSoFar?: Record<number, number[]>) => ({ body }: { body: { ids: number[] } }) =>
  encodeAlignedLapSet(timedLaps(body.ids.map((id) => laps.find((lap) => lap.id === id)!), lossSoFar));

export function timeLossRoutes(laps: LapMeta[] = LAPS, extra: Record<string, object> = {}): Record<string, object> {
  return sessionRoutes(laps, {
    "GET /api/tracks/2/corners": CORNERS,
    "POST /api/laps/aligned-telemetry": alignedAnswer(laps),
    ...extra,
  });
}

export async function readLoss(testId: string) {
  const scope = within(await screen.findByTestId(testId));
  const rows = await scope.findAllByTestId("corner-loss-row");
  return { corners: rows.map((row) => row.textContent), gap: scope.getByTestId("time-loss-gap").textContent };
}
