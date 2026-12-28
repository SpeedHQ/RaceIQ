import type { AnyWorkerJob } from "@raceiq/worker-pool/job";
import { sceneDecoders, type SceneDecoders } from "./scene-engine/decoders";
import type { SceneDecoder } from "./scene-engine/scene-decoder";
import { sceneJobToken } from "./scene-engine/scene-job-tokens";

export const sceneWorkerJobs: readonly AnyWorkerJob[] = (Object.keys(sceneDecoders) as (keyof SceneDecoders)[]).map((name) => {
  const { decode, transfer, retire } = sceneDecoders[name] as SceneDecoder<unknown, object>;
  return { token: sceneJobToken(name), prepareLap: false, run: decode, transfer, retire } as AnyWorkerJob;
});
