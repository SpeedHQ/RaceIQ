import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import type { Triplet } from "@raceiq/game-kunos/triplet-pipeline";

export const REPLAY_CHANNEL = "raceiq-live-worker-test";

export interface ReplayPlan {
  /** Frames per second drop by this factor, so a whole lap replays in seconds. */
  stride: number;
  from?: number;
  to?: number;
  /** Relabels capture frames from the first up to the second index as Free Roam. */
  freeRoam?: readonly [number, number];
  maxPendingFrames?: number;
}

const CAPTURE = "packages/test-fixtures/artifacts/sessions/ac-evo-2026-04-15T17-12-25-825Z.bin.gz";

export function replayFrames({ stride, from = 0, to, freeRoam = [0, 0] }: ReplayPlan): Triplet[] {
  return readKunosFrames(CAPTURE).map((frame, index) => ({ frame, index })).slice(from, to)
    .filter(({ index }) => index % stride === 0)
    .map(({ frame, index }) => {
      if (index < freeRoam[0] || index >= freeRoam[1]) return frame;
      const staticData = Buffer.from(frame.staticData);
      for (const [field, value] of [[STATIC_EVO.track, "Eifel"], [STATIC_EVO.track_configuration, "Freeroam"]] as const) {
        staticData.fill(0, field.offset, field.offset + field.size);
        staticData.write(value, field.offset, "latin1");
      }
      return { ...frame, staticData };
    });
}
