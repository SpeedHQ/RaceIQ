import { typedArrayToBase64 } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { ReplayWindowResponse } from "@raceiq/lap-replay-contracts";

export interface FieldSample { t: number; f?: number; x?: number; z?: number; yaw?: number; speed?: number }

export function lapWindow(lapId: number, samples: readonly FieldSample[], lapTime = 100): ReplayWindowResponse["laps"][number] {
  const channel = (read: (sample: FieldSample) => number) => typedArrayToBase64(Float32Array.from(samples, read));
  const bytes = typedArrayToBase64(new Uint8Array(samples.length));
  return { lapId, status: "ready", lapTime, count: samples.length, channels: {
    timeS: channel((sample) => sample.t), fraction: channel((sample) => sample.f ?? sample.t / 100),
    x: channel((sample) => sample.x ?? sample.t), y: channel(() => 2), z: channel((sample) => sample.z ?? 0),
    yaw: channel((sample) => sample.yaw ?? 0), speed: channel((sample) => sample.speed ?? 10), throttle: bytes, brake: bytes,
  } };
}
