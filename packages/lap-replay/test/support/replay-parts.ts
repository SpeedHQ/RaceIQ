import { decodeReplayPart, encodeReplayPart, type LoadedReplayPart, type ReplayPartsResponse, type ReplayPartsSource, type SemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import { collectReplaySamples, flagReplayMotion, measureReplayClock, replayGapSeconds, semanticFrameSource, spreadHeldDistance } from "../../shared/prepare-samples";

/** Splits a recording at whole-lap frame numbers, the way the server does. */
export function splitReplay({ envelopes, requestedSemanticIds }: SemanticLapTelemetry, cuts: readonly number[]): { list: ReplayPartsResponse; parts: LoadedReplayPart[] } {
  const source = semanticFrameSource(envelopes);
  const maximumGapSeconds = replayGapSeconds(source.simulator, () => envelopes.map((_, frame) => source.observedAt(frame)));
  const samples = collectReplaySamples(source, { clock: measureReplayClock(source), maximumGapSeconds });
  spreadHeldDistance(source, samples);
  const motion = flagReplayMotion(source, samples);
  const starts = [0, ...cuts];
  const firstSamples = starts.map((start) => samples.frame.findIndex((frame) => frame >= start));
  const parts = starts.map((firstFrame, index) => {
    const endFrame = starts[index + 1] ?? envelopes.length;
    const first = firstSamples[index]!, end = firstSamples[index + 1] ?? samples.time.length;
    const buffer = encodeReplayPart(firstFrame, envelopes.slice(firstFrame, endFrame), {
      frame: Uint32Array.from(samples.frame.slice(first, end), (frame) => frame - firstFrame),
      time: Float64Array.from(samples.time.slice(first, end)),
      distance: Float64Array.from(samples.distance.slice(first, end)),
      run: Uint32Array.from(samples.run.slice(first, end), (run) => run - samples.run[first]!),
      motion: motion.slice(first, end),
      continuesRun: first > 0 && samples.run[first] === samples.run[first - 1],
    }).buffer;
    return { buffer, data: decodeReplayPart(buffer) };
  });
  return {
    list: {
      revision: "first", frameCount: envelopes.length, requestedSemanticIds, sectorTimes: null, sectorStarts: null, maximumGapSeconds: maximumGapSeconds ?? null,
      parts: starts.map((firstFrame, index) => ({
        firstFrame, frameCount: (starts[index + 1] ?? envelopes.length) - firstFrame,
        startSeconds: samples.time[firstSamples[index]!]!,
        endSeconds: samples.time[firstSamples[index + 1] ?? samples.time.length - 1]!,
      })),
    },
    parts,
  };
}

/** The replay after only the parts with these indexes have arrived. */
export function loadedParts({ list, parts }: ReturnType<typeof splitReplay>, loaded: readonly number[]): ReplayPartsSource {
  return { list, parts: parts.map((part, index) => loaded.includes(index) ? part : null), summary: null };
}
