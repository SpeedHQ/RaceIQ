import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolveTrackBoundaryReference } from "@raceiq/backend-core/lap-analysis/insights";
import { decompressIfGzipSync } from "@raceiq/capture-formats/session/framing";
import { GapTrendTracker } from "@raceiq/live-engineer-core/gap-trend";
import { renderSpotter } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { LiveEngineerVoiceEngine } from "@raceiq/live-engineer-core/live-engineer-voice-engine";
import { ProximityRadar, isProximityMuted, semanticFrameTimeMs } from "@raceiq/live-engineer-core/proximity-radar";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { readRecordedTelemetry } from "@raceiq/game-servers/replay-packets";

export const MOMENT_DIR = resolve(import.meta.dir, "../../../apps/backend/test/live-engineer/moments");

export interface MomentSlice { file: string; sha256: string; source: string; byteStart: number; byteEnd: number }
export interface MomentIndex { game: "ac-evo"; session: string; startMs: number; slices: MomentSlice[] }
export interface MomentCallout { atS: number; key: string; text: string; about: string | null }

export const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const readMoment = (name: string): MomentIndex => JSON.parse(readFileSync(resolve(MOMENT_DIR, name, "moment.json"), "utf8")) as MomentIndex;

export function momentPackets(name: string): readonly TelemetryPacket[] {
  const { game, slices } = readMoment(name);
  return slices.flatMap(({ file, sha256: recorded }) => {
    const path = resolve(MOMENT_DIR, name, file);
    if (sha256(decompressIfGzipSync(readFileSync(path))) !== recorded) throw new Error(`${name}/${file} differs from the recorded session`);
    return readRecordedTelemetry(game, path).packets;
  });
}

export function replayMoment(name: string): MomentCallout[] {
  const moment = readMoment(name);
  const projector = new LiveTelemetryProjector();
  const gapTrends = new GapTrendTracker();
  const radar = new ProximityRadar();
  const detector = new RaceEventDetector({ allowUnsupportedGame: true });
  const callouts: MomentCallout[] = [];
  let atS = 0;
  let trackId = "";
  const engine = new LiveEngineerVoiceEngine({
    allowUnsupportedGame: true,
    emit: (message) => {
      if (message.type !== "live-engineer-callout" || message.family === "opponent-pace") return;
      callouts.push(message.family === "spotter"
        ? { atS, key: `spotter-${message.render.parameters.state}`, text: renderSpotter(message.render.parameters.state).text, about: null }
        : { atS, key: message.render.textKey, text: message.render.text, about: String(message.render.parameters.payload.carId ?? message.render.parameters.payload.competitorIndex ?? "") || null });
    },
  });
  for (const packet of momentPackets(name)) {
    if (!trackId && packet.trackId) {
      trackId = String(packet.trackId);
      const boundary = resolveTrackBoundaryReference(moment.game, trackId);
      gapTrends.setTrackCorridor(boundary.source === "track-data" ? boundary.corridor : null);
    }
    const { semanticFrame, radarFrame } = projector.project({ packet, receivedAtMs: packet.TimestampMS });
    if (!semanticFrame) continue;
    atS = (packet.TimestampMS - moment.startMs) / 1000;
    const gapFrame = radarFrame ?? semanticFrame;
    const timeMs = semanticFrameTimeMs(gapFrame);
    const nearby = radar.feed(gapFrame, timeMs, undefined, isProximityMuted(packet));
    engine.consume(detector.detect(semanticFrame, { gapTrend: gapTrends.feed(gapFrame, timeMs), radar: nearby?.radar, spotter: nearby?.spotter }));
  }
  return callouts;
}
