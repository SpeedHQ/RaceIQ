import { decodeReplayPart, type LoadedReplayPart, type ReplayPartsResponse, type ReplaySession, type ReplaySummaryResponse } from "@raceiq/lap-replay-contracts";
import type { TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { replayPartsLap } from "./replay-parts-lap";

/** A lap that loads in parts, as sent to the renderer: only the parts it does not have yet. */
interface SceneLapParts {
  list: ReplayPartsResponse;
  summary: ReplaySummaryResponse | null;
  projection: TrackProjection | null;
  trackLengthM?: number;
  /** The recording changed: parts sent before no longer count. */
  restart: boolean;
  added: { index: number; buffer: ArrayBuffer }[];
}
export type ScenePair = ReplaySession | (Omit<ReplaySession, "a"> & { a: SceneLapParts });

export class ScenePartsSender {
  private list: ReplayPartsResponse | null = null;
  private readonly sent = new Set<LoadedReplayPart>();

  prepare(pair: ReplaySession, projection: TrackProjection | null): ScenePair {
    const { a } = pair;
    if (!a.parts) return pair;
    const { list, parts, summary } = a.parts.source;
    const restart = this.list !== list;
    if (restart) this.sent.clear();
    this.list = list;
    const added: SceneLapParts["added"] = [];
    for (const [index, part] of parts.entries()) {
      if (!part || this.sent.has(part)) continue;
      this.sent.add(part);
      added.push({ index, buffer: part.buffer });
    }
    return { ...pair, a: { list, summary, projection, trackLengthM: a.trackLengthM, restart, added } };
  }
}

export class ScenePartsReceiver {
  private parts: (LoadedReplayPart | null)[] = [];

  receive(pair: ScenePair): ReplaySession {
    if (!("added" in pair.a)) return { ...pair, a: pair.a };
    const { list, summary, projection, trackLengthM, restart, added } = pair.a;
    this.parts = restart ? list.parts.map(() => null) : [...this.parts];
    for (const { index, buffer } of added) this.parts[index] = { buffer, data: decodeReplayPart(buffer) };
    return { ...pair, a: replayPartsLap({ list, parts: this.parts, summary }, { gameId: pair.gameId, projection, trackLengthM }) };
  }
}
