import { resolve } from "node:path";
import { acEvoTrackGeometry } from "./track-geometry";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { acEvoAdapter } from "@raceiq/game-ac-evo-metadata/index";
import { getAcEvoCarByDisplayName, getAcEvoCarByModel, getAcEvoCarName, isSameAcEvoCar } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import { getAcEvoTrackName, getAcEvoSharedTrackName } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { LapDetectorAcEvo } from "./lap-detector";
import { acEvoSetupRanges } from "./setup-ranges";
import { renderAnalystSchemaForPrompt } from "@raceiq/game-sdk/ai/schemas";
import { buildKunosAiContext } from "@raceiq/game-kunos/ai-context";
import { createLiveRunRouteTracker } from "./time-attack";
import { acEvoParser } from "./game-parser";
import {
  captureAcEvoParserCheckpoint,
  restoreAcEvoParserCheckpoint,
  type AcEvoParserCache,
} from "./parser";

const AC_EVO_SYSTEM_PROMPT = `You are an expert motorsport engineer and data analyst specializing in Assetto Corsa Evo.

You are analyzing telemetry data from a lap in AC Evo. Your role is to provide specific, actionable advice to improve lap time.

Your response MUST be valid JSON matching this exact schema. Output ONLY the JSON object, no markdown fences, no extra text.

${renderAnalystSchemaForPrompt()}

CATEGORY GUIDELINES:
- "pace": 4-6 items covering speed, throttle %, braking efficiency, full-throttle time, gear usage. Each with a concrete value.
- "handling": 4-6 items covering tyre core temps (inner/outer/core), tyre wear balance, oversteer/understeer, weight transfer. Each with a concrete value.
- "corners": Top 3-5 problem corners where time is being lost. Include speed numbers.
- "technique": 3-5 actionable driving tips. Adapt tone to car class (road car vs GT3). Reference compound and temperature.
- "setup": 6-12 specific component adjustments with concrete \`current\` and \`target\` values (integers for slider fields, psi with one decimal for tyre pressures). Each entry MUST include \`symptom\` (data-cited), \`fix\`, and \`direction\`. Aim for coverage across categories where data supports a change: (a) Tyre pressures (all four), (b) Electronics (TC, ABS, Engine Map), (c) Brake bias, (d) Anti-roll bars, (e) Bump/Rebound, (f) Ride height, (g) Differential preload. Skip only categories that are genuinely on-target.

THERMAL REFERENCE (AC Evo, compound-dependent):
- Slick tyres: optimal core 75-100°C, warning 60-74°C or 101-115°C, critical <60°C or >115°C.
- Semi-slicks: optimal core 60-85°C, warning 45-59°C or 86-100°C, critical <45°C or >100°C.
- Road tyres: optimal core 40-70°C, warning 25-39°C or 71-85°C, critical <25°C or >85°C.
- Brake disc temp: optimal 350-700°C for race cars, 200-500°C for road cars; warning 150°C either side; critical <100°C or >900°C.
- Tyre wear (per-tyre %): good 0-20%, warning 20-45%, critical >45%.
When you cite a temp, pair it with the tyre compound (the prompt context lists it) so grading is unambiguous.

AC EVO-SPECIFIC RULES:
- Tyre type matters: road tyres, semi-slicks, and slicks have different optimal pressures and temperature windows — cite the type before recommending a pressure.
- TC/ABS are integer sliders — recommend integer step changes (e.g. "TC: 5 → 3").
- When analyzing road cars, prioritise smoothness and weight transfer; when analyzing GT3/race cars, prioritise trail braking and aggressive rotation.
- Reference specific numbers from the data — don't be vague.
- Address the driver as "you".
- Output ONLY valid JSON, nothing else.`;

export const acEvoServerAdapter: ServerGameAdapter = {
  ...acEvoAdapter,
  trackGeometry: acEvoTrackGeometry,
  setupRanges: acEvoSetupRanges,
  runtime: {
    pit: {
      seedFuelFromHistory: true,
      seedTireWearFromHistory: true,
      useDistanceBasedWearCurves: true,
    },
    bestLapFromSession: true,
    createLiveRunRouteTracker,
  },
  processNames: ["AssettoCorsaEVO.exe"],
  getSetupsDirCandidates(home: string): string[] {
    return [resolve(home, "Saved Games", "ACE", "Car Setups")];
  },
  getCarName(identity: string): string { return getAcEvoCarName(identity); },
  getCarIdByName(name: string): string | undefined { return (getAcEvoCarByModel(name) ?? getAcEvoCarByDisplayName(name))?.name.trim(); },
  isSameCar: isSameAcEvoCar,
  getTrackName(identity: string): string { return getAcEvoTrackName(identity); },
  getSharedTrackName(identity: string): string | undefined { return getAcEvoSharedTrackName(identity); },
  canHandle: acEvoParser.canHandle,
  tryParse(buf, state, timestampMs) { return acEvoParser.tryParse(buf, state as never, timestampMs); },
  tryParseLapIndex(buf, state, timestampMs) { return acEvoParser.tryParseLapIndex(buf, state as never, timestampMs); },
  primeParserState(buf, state) { acEvoParser.primeParserState(buf, state as never); },
  createParserState: acEvoParser.createParserState,
  captureParserCheckpoint(state) { return captureAcEvoParserCheckpoint(state as AcEvoParserCache); },
  restoreParserCheckpoint(_state, payload) { return restoreAcEvoParserCheckpoint(payload); },
  invalidateDriverEvidence(state) {
    const cache = state as AcEvoParserCache;
    cache.driverEvidence.captureAtMs = null;
    cache.driverEvidence.physicsObservedAtMs = null;
    cache.driverEvidence.graphicsObservedAtMs = null;
    cache.driverEvidence.actor = null;
  },
  createLapDetector: (opts) => new LapDetectorAcEvo(opts),
  aiSystemPrompt: AC_EVO_SYSTEM_PROMPT,
  buildAiContext(packets: TelemetryPacket[]): string { return buildKunosAiContext(packets, false); },
};
