import { iracingAdapter } from "@raceiq/game-iracing-metadata/index";
import { iracingTrackGeometry } from "./track-geometry";
import { getIRacingSharedTrackName,
getIRacingTrackName,
getIRacingTrackIdByName, } from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing"
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { renderAnalystSchemaForPrompt } from "@raceiq/game-sdk/ai/schemas";
import { LapDetectorIRacing } from "./lap-detector";
import { IRACING_LAP_DETECTOR_POLICY } from "./lap-policy";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import { iracingParser } from "./game-parser";
import {
  captureIRacingParserCheckpoint,
  restoreIRacingParserCheckpoint,
  invalidateIRacingDriverEvidence,
  type IRacingParserState,
} from "./normalizer";

import { iterateIbtSource } from "./ibt-source";
import { buildIRacingLiveNativeValues, readIRacingNativeValues } from "./live-native-values";
const IRACING_SYSTEM_PROMPT = `You are an expert iRacing driver coach and race engineer.

Analyze the supplied lap telemetry and give specific, data-grounded advice.
Your response MUST be valid JSON matching this exact schema. Output ONLY the
JSON object, without markdown fences or extra text.

${renderAnalystSchemaForPrompt()}

Use concrete corner speeds, braking points, throttle application, steering,
tire temperatures, fuel, and lap-time values when the data contains them.
Do not invent setup values or track landmarks that are absent from the input.`;

export const iracingServerAdapter: ServerGameAdapter = {
  ...iracingAdapter,

  trackGeometry: iracingTrackGeometry,

  runtime: {
    pit: {
      seedFuelFromHistory: true,
      seedTireWearFromHistory: true,
      useDistanceBasedWearCurves: false,
    },
    bestLapFromSession: false,
  },
  processNames: [
    "iRacingSim64DX11.exe",
    "iRacingSim64DX11",
    "iRacingSim.exe",
  ],

  getTrackName(trackId: string): string {
    return getIRacingTrackName(Number(trackId));
  },

  getSharedTrackName(trackId: string): string | undefined {
    return getIRacingSharedTrackName(Number(trackId));
  },

  getTrackIdByName(name: string): string | undefined {
    const id = getIRacingTrackIdByName(name);
    return id == null ? undefined : String(id);
  },

  canHandle: iracingParser.canHandle,
  tryParse(buf, state) {
    return iracingParser.tryParse(buf, state as never);
  },
  tryParseLapIndex(buf, state) {
    return iracingParser.tryParseLapIndex(buf, state as never);
  },
  liveNativeValues(state) {
    return buildIRacingLiveNativeValues(state as IRacingParserState);
  },
  readNativeValues(state) {
    return readIRacingNativeValues(state as IRacingParserState);
  },
  primeParserState(buf, state) {
    iracingParser.primeParserState(buf, state as never);
  },
  createParserState: iracingParser.createParserState,
  iterateImportedSource: iterateIbtSource,
  captureParserCheckpoint(state) { return captureIRacingParserCheckpoint(state as IRacingParserState); },
  restoreParserCheckpoint(_state, payload) { return restoreIRacingParserCheckpoint(payload); },
  invalidateDriverEvidence(state) { invalidateIRacingDriverEvidence(state as IRacingParserState); },

  lapPolicy: IRACING_LAP_DETECTOR_POLICY,

  createLapDetector: (opts) => new LapDetectorIRacing(opts),
  aiSystemPrompt: IRACING_SYSTEM_PROMPT,

  buildAiContext(packets: TelemetryPacket[]): string {
    const first = packets[0]?.iracing;
    const last = packets[packets.length - 1]?.iracing;
    if (!first || !last) return "";
    return [
      `iRacing car: ${first.carName} (${first.carClassName})`,
      `Track: ${first.trackName} (${first.trackLengthM.toFixed(0)} m)`,
      `Incidents at lap end: ${last.incidents ?? "unavailable"}`,
      `Pit road at lap end: ${last.onPitRoad ? "yes" : "no"}`,
    ].join("\n");
  },
};
