import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { ENGINEER_REPLAY_PRESETS, type LiveEngineerSessionReplayV1 } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import { createLiveEngineerReplayRoutes } from "@raceiq/live-engineer/server";
import { registerRaceStrategyFeature } from "@raceiq/race-strategy-core/server";
import { readRecordedTelemetry } from "@raceiq/game-servers/replay-packets";
import { initServerGameAdapters } from "@raceiq/game-servers";
import { resolveTrackBoundaryReference } from "@raceiq/backend-core/lap-analysis/insights";
import { RACE_EVENT_DETECTORS, capabilities, evaluateRaceEngineerAvailability, gameRequirements, type RaceEventDetectorDescriptor } from "@raceiq/live-engineer-core/race-events/detector";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
export const BASELINE_DIR = resolve(import.meta.dir, "../test/callout-baselines");
export const CAPABILITIES_FILE = "capabilities.json";
export const replayFile = (presetId: string) => `replay-${presetId}.json`;
/** Written once from the original recording and never regenerated: list intended new calls in callout-baselines.test.ts. */
export const FROZEN_PRESETS: ReadonlySet<string> = new Set(["ac-evo-multi-lap"]);
export const spokenFile = (presetId: string) => `spoken-${presetId}.json`;
const SPOKEN_STAGES: Readonly<Record<string, true>> = { selected: true, callout: true, "voice-line": true };

const probeValue = (semanticId: string, fresh: boolean) =>
  ({ semanticId, value: 0, unit: null, mappingStatus: "direct", state: fresh ? "ok" : "missing", confidence: 1, freshness: fresh ? "fresh" : "stale", limitations: [] });

function gateSnapshot(item: RaceEventDetectorDescriptor<any>, game: GameId): { mode: "none" | "single" | "any" | "all"; ids: string[] } {
  const ids = [...gameRequirements(item, game)];
  if (ids.length < 2) return { mode: ids.length === 0 ? "none" : "single", ids };
  const available = ids.some((freshId) => evaluateRaceEngineerAvailability(item, {
    simulator: game, ids, values: ids.map((id) => probeValue(id, id === freshId)),
  } as never, game).lifecycle === "ready");
  return { mode: available ? "any" : "all", ids };
}

export function buildCapabilitySnapshot(): unknown {
  return Object.fromEntries(KNOWN_GAME_IDS.map((game: GameId) => {
    const caps = capabilities(game);
    return [game, Object.fromEntries(RACE_EVENT_DETECTORS.map((item) => [item.family, {
      capability: caps[item.family],
      implementationStatus: item.implementationStatus,
      gate: gateSnapshot(item, game),
    }]))];
  }));
}

async function replayPreset(preset: (typeof ENGINEER_REPLAY_PRESETS)[number]): Promise<LiveEngineerSessionReplayV1> {
  const previousRoot = process.env.RACEIQ_APP_ROOT;
  process.env.RACEIQ_APP_ROOT = REPO_ROOT;
  try {
    return await replayRecording(preset);
  } finally {
    if (previousRoot === undefined) delete process.env.RACEIQ_APP_ROOT;
    else process.env.RACEIQ_APP_ROOT = previousRoot;
  }
}

const UNDATED_FRAME_TIME_MS = 1_000_000;

/** Kunos frames recorded without a capture time get the wall clock at decode, so a slow decode would look like race time passing. The pinned files hold no elapsed time for them. */
function readRecording(gameId: GameId, path: string): { packets: readonly TelemetryPacket[] } {
  const recording = readRecordedTelemetry(gameId, path);
  if (gameId !== "acc" && gameId !== "ac-evo") return recording;
  for (const packet of recording.packets) {
    if (packet.extendedRaceIQ?.frameTimeMs === undefined) packet.TimestampMS = UNDATED_FRAME_TIME_MS;
  }
  return recording;
}

async function replayRecording(preset: (typeof ENGINEER_REPLAY_PRESETS)[number]): Promise<LiveEngineerSessionReplayV1> {
  initServerGameAdapters();
  const routes = createLiveEngineerReplayRoutes({
    readRecording,
    loadSession: () => Promise.reject(new Error("persisted sessions are not used by baselines")),
    trackCorridor: (gameId, trackId) => {
      const boundary = gameId === "ac-evo" ? resolveTrackBoundaryReference(gameId, trackId) : null;
      return boundary?.source === "track-data" ? boundary.corridor : null;
    },
  });
  const query = new URLSearchParams({ gameId: preset.recordingGameId, scenario: preset.backendScenario });
  const response = await routes.request(`/api/dev/live-engineer/session-replay?${query}`);
  if (!response.ok) throw new Error(await response.text());
  return await response.json() as LiveEngineerSessionReplayV1;
}

function replayTriggerRows(replay: LiveEngineerSessionReplayV1): [number, string, string, unknown][] {
  return replay.annotations
    .filter((annotation) => annotation.stage === "trigger")
    .map((annotation) => [replay.frames[annotation.frameIndex]!.sourceSequence, annotation.family, annotation.action, annotation.payload]);
}

function replaySpokenRows(replay: LiveEngineerSessionReplayV1): unknown[][] {
  return replay.annotations
    .filter((annotation) => SPOKEN_STAGES[annotation.stage] === true)
    .map((annotation) => [
      replay.frames[annotation.frameIndex]!.sourceSequence,
      annotation.stage,
      annotation.family,
      annotation.action,
      annotation.priority,
      annotation.payload,
      annotation.renderedText,
      annotation.segmentIds,
      annotation.audioLineId ?? null,
    ]);
}

interface ReplaySnapshots { replay: LiveEngineerSessionReplayV1; events: unknown; spoken: unknown }

export async function buildReplaySnapshots(preset: (typeof ENGINEER_REPLAY_PRESETS)[number]): Promise<ReplaySnapshots> {
  const replay = await replayPreset(preset);
  const head = { preset: preset.id, game: preset.recordingGameId, scenario: preset.backendScenario };
  return { replay, events: { ...head, events: replayTriggerRows(replay) }, spoken: { ...head, events: replaySpokenRows(replay) } };
}

const serializeCapabilities = (snapshot: unknown): string => `${JSON.stringify(snapshot, null, 2)}\n`;

function serializeReplay(snapshot: unknown): string {
  const { events, ...head } = snapshot as { events: unknown[] };
  const header = JSON.stringify(head).slice(0, -1);
  return `${header},"events":[\n${events.map((event) => JSON.stringify(event)).join(",\n")}\n]}\n`;
}

async function main(): Promise<void> {
  registerRaceStrategyFeature();
  mkdirSync(BASELINE_DIR, { recursive: true });
  writeFileSync(resolve(BASELINE_DIR, CAPABILITIES_FILE), serializeCapabilities(buildCapabilitySnapshot()));
  for (const preset of ENGINEER_REPLAY_PRESETS) {
    if (FROZEN_PRESETS.has(preset.id)) continue;
    const snapshots = await buildReplaySnapshots(preset);
    const events = serializeReplay(snapshots.events);
    const spoken = serializeReplay(snapshots.spoken);
    writeFileSync(resolve(BASELINE_DIR, replayFile(preset.id)), events);
    writeFileSync(resolve(BASELINE_DIR, spokenFile(preset.id)), spoken);
    console.log(`${preset.id}: events ${events.length} bytes, spoken ${spoken.length} bytes`);
  }
}

if (import.meta.main) await main();
