import type { SemanticReplayFrame, SpectateLap, SpectatePose, SpectateReading, SpectateStretch } from "@raceiq/lap-replay-contracts";
import { finiteNumber, validEntry } from "./spectate-values";

const wholeLapFrames = (lap: SpectateLap): readonly SemanticReplayFrame[] => "envelopes" in lap.replay ? lap.replay.envelopes : [];

export function lapFrameCount(lap: SpectateLap): number {
  return lap.parts ? lap.parts.source.list.frameCount : wholeLapFrames(lap).length;
}

export function lapFrame(lap: SpectateLap, index: number): SemanticReplayFrame | undefined {
  return lap.parts ? lap.parts.frameAt(index) : wholeLapFrames(lap)[index];
}

/** Undefined when the lap has no placed poses and draws its recorded positions. */
export function lapFramePose(lap: SpectateLap, index: number): SpectatePose | null | undefined {
  if (lap.parts) return lap.parts.scenePoseAt(index);
  const frame = wholeLapFrames(lap)[index];
  return frame && lap.frameScenePoses?.has(frame) ? lap.frameScenePoses.get(frame) ?? null : undefined;
}

/** Index in the whole lap of the frame a reading shows, or -1. */
export function readingFrameIndex(lap: SpectateLap, reading: Pick<SpectateReading, "frame" | "frameIndex"> | null | undefined): number {
  if (!reading?.frame) return -1;
  if (reading.frameIndex !== undefined) return reading.frameIndex;
  const { sequence } = reading.frame;
  const frames = wholeLapFrames(lap);
  let low = 0, high = frames.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (frames[middle]!.sequence < sequence) low = middle + 1;
    else high = middle;
  }
  return frames[low]?.sequence === sequence ? low : -1;
}

/** The recorded lap clock of every frame; NaN where it was not recorded. */
export function recordedLapClock(lap: SpectateLap): number[] {
  const id = "timing.current-lap";
  if (!lap.parts) {
    return wholeLapFrames(lap).map((frame) => {
      const clock = frame.values.find((entry) => entry.semanticId === id);
      return clock && validEntry(clock) ? finiteNumber(clock.value) ?? Number.NaN : Number.NaN;
    });
  }
  return lap.parts.source.parts.flatMap((part) => {
    if (!part) return [];
    const clock = part.data.channels.get(id);
    return Array.from({ length: part.data.frameCount }, (_, frame) =>
      clock && validEntry(clock.qualityAt(frame)) ? finiteNumber(clock.valueAt(frame)) ?? Number.NaN : Number.NaN);
  });
}

export function lapSimulator(lap: SpectateLap): string | undefined {
  return lap.parts ? lap.parts.source.parts.find((part) => part !== null)?.data.simulator : wholeLapFrames(lap)[0]?.simulator;
}

export function isLapComplete(lap: SpectateLap): boolean {
  return lap.parts?.complete ?? true;
}

const EVERYTHING: SpectateStretch = { start: -Infinity, end: Infinity };
/** The loaded stretch around a time; null when that moment is not loaded. */
export function loadedStretchAt(lap: SpectateLap, time: number): SpectateStretch | null {
  if (!lap.parts) return EVERYTHING;
  return lap.parts.stretches.find((stretch) => time >= stretch.start && time <= stretch.end) ?? null;
}
