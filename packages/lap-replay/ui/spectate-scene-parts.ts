import { decodeReplayPart, type LoadedReplayPart, type ReplayPartsResponse, type ReplayPartsSource, type ReplaySession, type ReplaySummaryResponse, type SpectateLap } from "@raceiq/lap-replay-contracts";
import type { TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { replayPartsLap, replayPartsPair } from "./replay-parts-lap";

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
export type ScenePair = Omit<ReplaySession, "a" | "b"> & { a: SpectateLap | SceneLapParts; b: SpectateLap | SceneLapParts | null };

class LapPartsSender {
  private list: ReplayPartsResponse | null = null;
  private readonly sent = new Set<LoadedReplayPart>();

  prepare(lap: SpectateLap, projection: TrackProjection | null): SpectateLap | SceneLapParts {
    if (!lap.parts) return lap;
    const { list, parts, summary } = lap.parts.source;
    const restart = this.list !== list;
    if (restart) this.sent.clear();
    this.list = list;
    const added: SceneLapParts["added"] = [];
    for (const [index, part] of parts.entries()) {
      if (!part || this.sent.has(part)) continue;
      this.sent.add(part);
      added.push({ index, buffer: part.buffer });
    }
    return { list, summary, projection, trackLengthM: lap.trackLengthM, restart, added };
  }
}

export class ScenePartsSender {
  private readonly a = new LapPartsSender();
  private readonly b = new LapPartsSender();

  prepare(pair: ReplaySession, projection: TrackProjection | null): ScenePair {
    return { ...pair, a: this.a.prepare(pair.a, projection), b: pair.b && this.b.prepare(pair.b, projection) };
  }
}

class LapPartsReceiver {
  private parts: (LoadedReplayPart | null)[] = [];

  receive({ list, summary, restart, added }: SceneLapParts): ReplayPartsSource {
    this.parts = restart ? list.parts.map(() => null) : [...this.parts];
    for (const { index, buffer } of added) this.parts[index] = { buffer, data: decodeReplayPart(buffer) };
    return { list, parts: this.parts, summary };
  }
}

export class ScenePartsReceiver {
  private readonly a = new LapPartsReceiver();
  private readonly b = new LapPartsReceiver();

  receive({ a, b, ...session }: ScenePair): ReplaySession {
    const { gameId, comparison: { traces } } = session;
    const comparison = traces && { traces };
    if ("added" in a && b && "added" in b) {
      const [lapA, lapB] = replayPartsPair([this.a.receive(a), this.b.receive(b)], { gameId, projection: a.projection, trackLengthM: a.trackLengthM, comparison });
      return { ...session, a: lapA, b: lapB };
    }
    const lapOf = (lap: SpectateLap | SceneLapParts, side: "a" | "b"): SpectateLap => "added" in lap
      ? replayPartsLap(this[side].receive(lap), { gameId, projection: lap.projection, trackLengthM: lap.trackLengthM, comparison, side: b ? side : undefined })
      : lap;
    return { ...session, a: lapOf(a, "a"), b: b && lapOf(b, "b") };
  }
}
