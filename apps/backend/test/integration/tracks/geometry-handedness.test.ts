import { describe, expect, test } from "bun:test";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { readAMS2DumpFrames } from "@raceiq/capture-formats/ams2/dump";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { resolveTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { ams2ServerAdapter } from "@raceiq/game-ams2";
import { acEvoRecordingSupport } from "@raceiq/game-ac-evo/test-support/recordings";
import { accRecordingSupport } from "@raceiq/game-acc/test-support/recordings";
import { f1RecordingSupport } from "@raceiq/game-f1-2025/test-support/recordings";
import { fmRecordingSupport } from "@raceiq/game-fm-2023/test-support/recordings";
import { iracingRecordingSupport } from "@raceiq/game-iracing/test-support/recordings";
import { remoteFixturePaths } from "@raceiq/test-support/data/remote-fixtures";
import { lmuRecordingSupport } from "@raceiq/game-lmu/test-support/recordings";
import { getTrackGeometry } from "@raceiq/tracks-catalogue/server/track-geometry";
import type { GameId } from "@raceiq/shared/games/ids";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { deadReckonIRacingPosition } from "@raceiq/shared/racing/tracks/path";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { materializeRawFixture } from "@raceiq/test-support/data/materialize-recording-fixtures";
import { readRecordingFixtureIndex } from "@raceiq/test-support/data/recording-fixture";
import { recordingFixtureFrames } from "@raceiq/test-support/data/recording-fixture-frames";
import { iterateIbtSource } from "@raceiq/game-iracing/ibt-source";
import { loadAcEvoSvgBoundaryByName } from "@raceiq/shared/racing/tracks/geometry/ac-evo-svg";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { iterateSessionCaptureRecordsAsync, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import type { RecordingGameSupport } from "@raceiq/test-support/recordings/parse-dump";
import {
  cornerAgreement,
  drawnDirection,
  drawnDirectionFromPointOrder,
  findGuideSlug,
  labelledCorners,
  overlayFit,
  type OverlayFit,
  traversalSign,
  type DrawnDirection,
} from "@raceiq/test-support/tracks/handedness";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

type Frame = "canonical" | "mirrored";

/**
 * Every game's parsed telemetry and bundled geometry draw in the canonical frame (contract D3):
 * plotted as X right / Z down with no flip, a real clockwise circuit draws clockwise.
 * iRacing telemetry carries no world position, so only its bundled official outline is audited.
 */
const EXPECTED_FRAME = "canonical";

interface RealDirection {
  /** Matched against the track name with everything but letters and digits removed, lowercased. */
  pattern: RegExp;
  direction: DrawnDirection;
  source: string;
  /** Guide slugs (packages/shared/data/tracks/meta/<slug>.json), most specific first. */
  slugs: string[];
}

/** Published running direction of real circuits. Only circuits with a firm published direction are listed. */
const REAL_DIRECTION: RealDirection[] = [
  { pattern: /brandshatchindy/, direction: "CW", source: "Wikipedia: Brands Hatch (circuits run clockwise)", slugs: ["brands-hatch-indy"] },
  { pattern: /brands?hatch/, direction: "CW", source: "Wikipedia: Brands Hatch (GP circuit runs clockwise)", slugs: ["brands-hatch"] },
  { pattern: /roadamerica/, direction: "CW", source: "Wikipedia: Road America (clockwise)", slugs: ["road-america"] },
  { pattern: /lusail|losail/, direction: "CW", source: "Wikipedia: Lusail International Circuit (clockwise)", slugs: ["lusail"] },
  { pattern: /hermanosrodriguez|mexicocity/, direction: "CW", source: "Wikipedia: Autodromo Hermanos Rodriguez (clockwise)", slugs: ["mexico-city"] },
  { pattern: /redbullring|spielberg|a1ring/, direction: "CW", source: "Wikipedia: Red Bull Ring (clockwise)", slugs: ["spielberg", "red-bull-ring"] },
  { pattern: /nordschleife/, direction: "CW", source: "Wikipedia: Nurburgring Nordschleife (clockwise)", slugs: ["nordschleife"] },
  { pattern: /spa/, direction: "CW", source: "Wikipedia: Circuit de Spa-Francorchamps (clockwise)", slugs: ["spa"] },
  { pattern: /monza/, direction: "CW", source: "Wikipedia: Monza Circuit (clockwise)", slugs: ["monza"] },
  { pattern: /silverstone/, direction: "CW", source: "Wikipedia: Silverstone Circuit (clockwise)", slugs: ["silverstone"] },
  { pattern: /bahrain|sakhir/, direction: "CW", source: "Wikipedia: Bahrain International Circuit (clockwise)", slugs: ["bahrain"] },
  { pattern: /watkinsglen/, direction: "CW", source: "Wikipedia: Watkins Glen International (clockwise)", slugs: ["watkins-glen"] },
  { pattern: /roadatlanta/, direction: "CW", source: "Wikipedia: Road Atlanta (clockwise)", slugs: ["road-atlanta"] },
  { pattern: /catalunya|barcelona/, direction: "CW", source: "Wikipedia: Circuit de Barcelona-Catalunya (clockwise)", slugs: ["catalunya"] },
  { pattern: /zandvoort/, direction: "CW", source: "Wikipedia: Circuit Zandvoort (clockwise)", slugs: ["zandvoort"] },
  { pattern: /hungaroring|budapest/, direction: "CW", source: "Wikipedia: Hungaroring (clockwise)", slugs: ["budapest", "hungaroring"] },
  { pattern: /imola/, direction: "CCW", source: "Wikipedia: Autodromo Enzo e Dino Ferrari (anticlockwise)", slugs: ["imola"] },
  { pattern: /interlagos/, direction: "CCW", source: "Wikipedia: Autodromo Jose Carlos Pace (anticlockwise)", slugs: ["interlagos"] },
  { pattern: /circuitoftheamericas|cota|austin/, direction: "CCW", source: "Wikipedia: Circuit of the Americas (anticlockwise)", slugs: ["austin"] },
  { pattern: /yasmarina|abudhabi/, direction: "CCW", source: "Wikipedia: Yas Marina Circuit (anticlockwise)", slugs: ["yas-marina", "abu-dhabi"] },
  { pattern: /bakucity|baku/, direction: "CW", source: "Wikipedia: Baku City Circuit (clockwise)", slugs: ["baku"] },
  { pattern: /daytona/, direction: "CCW", source: "Daytona International Speedway road course runs anticlockwise (assignment B1)", slugs: ["daytona"] },
  { pattern: /touristenfahrten/, direction: "CW", source: "Wikipedia: Nurburgring Nordschleife (Touristenfahrten run the Nordschleife clockwise)", slugs: ["nordschleife"] },
  { pattern: /navarra/, direction: "CW", source: "circuitodenavarra.com circuit layouts (clockwise)", slugs: ["navarra"] },
];

const SESSIONS = "packages/test-fixtures/artifacts/sessions";
const REPO_ROOT = resolve(import.meta.dir, "../../../../..");

/** Streamed fixtures decompress past Node's 4 GiB buffer limit, so their frames are parsed one at a time. */
type StreamedSource = { streamIndex: string } | { streamParts: string[] };
type FixtureSource = { file: string } | { index: string } | { ibt: string } | StreamedSource;

interface FixtureSpec {
  game: GameId;
  name: string;
  source: FixtureSource;
  /** Fixture track ids that are synthetic and absent from the game catalog; resolved to the real catalog id by track name. */
  trackId?: string;
  /** Why this recording cannot show its frame: no circuit identity, no driving, or no decodable frames. */
  unmeasurable?: string;
  /** Open-world capture with no circuit geometry of its own; overlaid on this AC EVO boundary, whose world coordinates it shares. */
  referenceBoundary?: string;
  /** Capture whose world origin predates the current game coordinates; direction and corner labels are still verified. */
  overlayExempt?: string;
  /** Free-roam route the capture drives; its route geometry is the overlay reference. */
  routeId?: string;
}

const FIXTURES: FixtureSpec[] = [
  { game: "fm-2023", name: "fm-2023-2026-04-09T21-53-00-102Z", source: { file: `${SESSIONS}/fm-2023-2026-04-09T21-53-00-102Z.bin.gz` } },
  { game: "fm-2023", name: "fm-2023-2026-04-09T21-55-03-186Z", source: { index: `${SESSIONS}/fm-2023-2026-04-09T21-55-03-186Z/fixture.json` } },
  { game: "fm-2023", name: "fm-2023-with-pitting", source: { index: `${SESSIONS}/fm-2023-with-pitting/fixture.json` } },
  { game: "fm-2023", name: "fm-2023-2026-09-21T02-02-34-009Z", source: { file: `${SESSIONS}/fm-2023-2026-09-21T02-02-34-009Z.bin.gz` } },
  { game: "f1-2025", name: "f1-2025-2026-04-09T21-34-10-190Z", source: { file: `${SESSIONS}/f1-2025-2026-04-09T21-34-10-190Z.bin.gz` } },
  { game: "f1-2025", name: "f1-2025-2026-04-22T11-42-43-029Z", source: { index: `${SESSIONS}/f1-2025-2026-04-22T11-42-43-029Z/fixture.json` } },
  { game: "acc", name: "acc-2026-04-12T21-16-07-841Z", source: { file: `${SESSIONS}/acc-2026-04-12T21-16-07-841Z.bin.gz` } },
  { game: "ac-evo", name: "session-ac-evo-mid-2026-04-21T20-24-34-810Z", source: { index: `${SESSIONS}/session-ac-evo-mid-2026-04-21T20-24-34-810Z/fixture.json` } },
  { game: "lmu", name: "lmu-2026-09-19T20-09-44-686Z", source: { file: "packages/game-lmu/test/fixtures/laps/lmu-2026-09-19T20-09-44-686Z.bin.gz" } },
  { game: "ams2", name: "ams2-time-trial", source: { file: `${SESSIONS}/ams2-time-trial.bin.gz` } },
  { game: "ams2", name: "ams2-qualifying", source: { file: `${SESSIONS}/ams2-qualifying.bin.gz` } },
  { game: "iracing", name: "iracing-daytona-am-vantage-gt3-pit", source: { file: `${SESSIONS}/iracing-daytona-am-vantage-gt3-pit.bin.gz` } },
  { game: "iracing", name: "iracing-road-america-gt3", source: { index: `${SESSIONS}/iracing-road-america-gt3/fixture.json` }, trackId: "18" },
  { game: "acc", name: "acc-2026-04-10T02-28-56-651Z", source: { file: `${SESSIONS}/acc-2026-04-10T02-28-56-651Z.bin.gz` }, unmeasurable: "ACCTEST v2 frame stream is corrupt; readKunosFrames yields 0 triplets" },
  { game: "acc", name: "acc-2026-04-10T02-55-22-777Z", source: { file: `${SESSIONS}/acc-2026-04-10T02-55-22-777Z.bin.gz` } },
  { game: "acc", name: "acc-2026-04-10T02-59-28-972Z", source: { file: `${SESSIONS}/acc-2026-04-10T02-59-28-972Z.bin.gz` } },
  { game: "acc", name: "acc-2026-04-12T21-44-38-899Z", source: { file: `${SESSIONS}/acc-2026-04-12T21-44-38-899Z.bin.gz` } },
  { game: "acc", name: "acc-2026-04-23T16-42-16-158Z", source: { index: `${SESSIONS}/acc-2026-04-23T16-42-16-158Z/fixture.json` } },
  { game: "ac-evo", name: "ac-evo-2026-04-15T17-12-25-825Z", source: { file: `${SESSIONS}/ac-evo-2026-04-15T17-12-25-825Z.bin.gz` }, unmeasurable: "free-roam capture whose frames carry no track identity" },
  { game: "ac-evo", name: "ac-evo-unknown-track-session17", source: { file: `${SESSIONS}/ac-evo-unknown-track-session17.bin.gz` } },
  { game: "ac-evo", name: "session-ac-evo-menu-exit-2026-04-23T18-11-48-959Z", source: { file: `${SESSIONS}/session-ac-evo-menu-exit-2026-04-23T18-11-48-959Z.bin.gz` }, unmeasurable: "menu-only capture; the car never moves" },
  { game: "ac-evo", name: "evo-inline-bootstrap", source: { file: `${SESSIONS}/evo-inline-bootstrap.bin.gz` }, unmeasurable: "parser-bootstrap sample holding a single frame" },
  { game: "ac-evo", name: "ac-evo-eifel-restart-2026-12-12", source: { index: `${SESSIONS}/ac-evo-eifel-restart-2026-12-12/fixture.json` }, routeId: "ta_verborgene_strecke" },
  { game: "ac-evo", name: "ac-evo-tourist-2026-10-10", source: { streamParts: [`${SESSIONS}/ac-evo-tourist-2026-10-10.bin.gz.part1`, `${SESSIONS}/ac-evo-tourist-2026-10-10.bin.gz.part2`] }, referenceBoundary: "nordschleife" },
  { game: "lmu", name: "lmu-2026-09-22T21-18-23-218Z", source: { streamIndex: `${SESSIONS}/lmu-2026-09-22T21-18-23-218Z/fixture.json` } },
  { game: "lmu", name: "lmu-2026-10-22T21-59-41-929Z", source: { streamIndex: `${SESSIONS}/lmu-2026-10-22T21-59-41-929Z/fixture.json` } },
  { game: "lmu", name: "lmu-spa-iron-lynx-gte", source: { file: `${SESSIONS}/lmu-spa-iron-lynx-gte.bin.gz` }, overlayExempt: "legacy LMU Spa capture uses an earlier world origin" },
  { game: "lmu", name: "lmu-real-opponents-2026-10-22", source: { file: "packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-2026-10-22.bin.gz" } },
  { game: "lmu", name: "lmu-real-opponents-grid-2026-10-22", source: { file: "packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-grid-2026-10-22.bin.gz" }, unmeasurable: "grid-only capture; the player car never moves" },
  { game: "ams2", name: "ams2-legacy-owned-offset", source: { streamParts: [`${SESSIONS}/ams2-legacy-owned-offset.bin.gz`] } },
  { game: "ams2", name: "ams2-weekend-sparse-qualifying", source: { file: `${SESSIONS}/ams2-weekend-sparse-qualifying.bin.gz` } },
  { game: "ams2", name: "ams2-invalid-finish-pit-timer-clear", source: { index: `${SESSIONS}/ams2-invalid-finish-pit-timer-clear/fixture.json` } },
  { game: "ams2", name: "ams2-race-pit-stop", source: { index: `${SESSIONS}/ams2-race-pit-stop/fixture.json` } },
  { game: "iracing", name: "iracing-navarra-mx5-2026-10-19", source: { ibt: `${SESSIONS}/iracing-navarra-mx5-2026-10-19.ibt` } },
];

/** Committed recording file(s) a fixture reads, as `git ls-files` paths with `.partN` pieces folded into one recording. */
function committedRecordings(source: FixtureSource): string[] {
  if ("file" in source) return [source.file];
  if ("ibt" in source) return [source.ibt];
  if ("streamParts" in source) return [...new Set(source.streamParts.map((part) => part.replace(/\.part\d+$/, "")))];
  const index = "index" in source ? source.index : source.streamIndex;
  const { file } = JSON.parse(readFileSync(resolve(REPO_ROOT, index), "utf8")) as { file: string };
  return [`${dirname(index)}/${file}`];
}

const ams2RecordingSupport: RecordingGameSupport = {
  adapter: ams2ServerAdapter,
  async *readPackets(dumpPath) {
    const parserState = ams2ServerAdapter.createParserState?.() ?? null;
    for await (const frame of readAMS2DumpFrames(dumpPath)) {
      const packet = ams2ServerAdapter.tryParse(frame, parserState);
      if (packet) yield { packet };
    }
  },
};

const RECORDING_SUPPORT: Record<Exclude<GameId, "gt7" | "raceroom">, RecordingGameSupport> = {
  "fm-2023": fmRecordingSupport,
  "f1-2025": f1RecordingSupport,
  acc: accRecordingSupport,
  "ac-evo": acEvoRecordingSupport,
  lmu: lmuRecordingSupport,
  ams2: ams2RecordingSupport,
  iracing: iracingRecordingSupport,
};

/** iRacing's SDK row has no world position; its telemetry trace is always empty. */
const GAME_WITHOUT_WORLD_POSITION: GameId = "iracing";

const MIN_SPEED_MS = 5;
const MIN_SAMPLE_SPACING_M = 5;
const MIN_TRACE_SAMPLES = 100;
const MIN_DEAD_RECKONED_LAP_PACKETS = 1_000;
const MAX_DRIVEN_STEP_M = 100;
const TRACE_COVERAGE_LAPS = 1.2;

interface IRacingLapPath {
  x: number[];
  z: number[];
  lastTimestampMS: number;
  lastYaw: number;
}

interface RecordedTrace {
  trackId: string;
  trackLabels: string[];
  trace: Point[];
  /** iRacing only: dead-reckoned path per lap, since its rows carry no world position. */
  laps: Map<number, IRacingLapPath>;
  packetCount: number;
  sessionCount: number;
  traceDistanceM: number;
}

function emptyTrace(trackId = "", trackName: string | null = null, sessionCount = 0): RecordedTrace {
  return { trackId, trackLabels: trackName ? [trackName] : [], trace: [], laps: new Map(), packetCount: 0, sessionCount, traceDistanceM: 0 };
}

function recordTrackIdentity(recorded: RecordedTrace, packet: TelemetryPacket): void {
  if (!recorded.trackId && packet.trackId) recorded.trackId = packet.trackId;
  for (const label of [packet.ams2?.trackName, packet.lmu?.trackName]) {
    if (label && !recorded.trackLabels.includes(label)) recorded.trackLabels.push(label);
  }
}

function addDeadReckonedSample(laps: RecordedTrace["laps"], packet: TelemetryPacket): void {
  if (!(packet.Speed > MIN_SPEED_MS)) return;
  const lap = laps.get(packet.LapNumber);
  if (!lap) {
    laps.set(packet.LapNumber, { x: [0], z: [0], lastTimestampMS: packet.TimestampMS, lastYaw: packet.Yaw });
    return;
  }
  const dt = (packet.TimestampMS - lap.lastTimestampMS) / 1000;
  const last = { x: lap.x[lap.x.length - 1]!, z: lap.z[lap.z.length - 1]! };
  const next = dt <= 0 || dt > 1
    ? last
    : deadReckonIRacingPosition(
      { TimestampMS: lap.lastTimestampMS, Yaw: lap.lastYaw },
      { TimestampMS: packet.TimestampMS, Yaw: packet.Yaw, Speed: packet.Speed },
      last,
    );
  lap.x.push(next.x);
  lap.z.push(next.z);
  lap.lastTimestampMS = packet.TimestampMS;
  lap.lastYaw = packet.Yaw;
}

function hasMovingWorldPosition({ PositionX: x, PositionZ: z, Speed: speed }: TelemetryPacket): boolean {
  return Number.isFinite(x) && Number.isFinite(z) && !(x === 0 && z === 0) && speed > MIN_SPEED_MS;
}

function addWorldSample(recorded: RecordedTrace, packet: TelemetryPacket): void {
  if (!hasMovingWorldPosition(packet)) return;
  const { PositionX: x, PositionZ: z } = packet;
  const last = recorded.trace[recorded.trace.length - 1];
  if (last) {
    const step = Math.hypot(x - last.x, z - last.z);
    if (step < MIN_SAMPLE_SPACING_M) return;
    // Teleports (pit returns, restarts) cover no track, so they must not end the read early.
    if (step <= MAX_DRIVEN_STEP_M) recorded.traceDistanceM += step;
  }
  recorded.trace.push({ x, z });
}

function addPacket(recorded: RecordedTrace, game: GameId, packet: TelemetryPacket): void {
  recorded.packetCount++;
  recordTrackIdentity(recorded, packet);
  if (game === GAME_WITHOUT_WORLD_POSITION) addDeadReckonedSample(recorded.laps, packet);
  else addWorldSample(recorded, packet);
}

type TraceComplete = (recorded: RecordedTrace) => boolean;

async function readTrace(game: GameId, path: string, isComplete: TraceComplete): Promise<RecordedTrace> {
  if (game === "gt7" || game === "raceroom") throw new Error(`No ${game} lap recording fixture is available`);
  const recorded = emptyTrace();
  for await (const frame of RECORDING_SUPPORT[game].readPackets(path, {})) {
    if (frame.trackName && !recorded.trackLabels.includes(frame.trackName)) recorded.trackLabels.push(frame.trackName);
    addPacket(recorded, game, frame.packet);
    if (isComplete(recorded)) break;
  }
  if (recorded.packetCount === 0) return readStreamedTrace(game, path, isComplete);
  return recorded;
}

async function* concatenated(paths: readonly string[]): AsyncGenerator<Uint8Array> {
  for (const path of paths) yield* createReadStream(path);
}

async function* streamedRecords(source: StreamedSource | string): AsyncGenerator<SessionCaptureRecord | { kind: "frame"; frame: Buffer }> {
  if (typeof source === "string") {
    const file = createReadStream(resolve(REPO_ROOT, source));
    try {
      yield* iterateSessionCaptureRecordsAsync(source.endsWith(".gz") ? file.pipe(createGunzip()) : file, { strict: false });
    } finally {
      file.destroy();
    }
    return;
  }
  if ("streamIndex" in source) {
    const indexPath = resolve(REPO_ROOT, source.streamIndex);
    for await (const { frame } of recordingFixtureFrames(indexPath, await readRecordingFixtureIndex(indexPath))) {
      yield { kind: "frame", frame: Buffer.from(frame) };
    }
    return;
  }
  const parts = Readable.from(concatenated(source.streamParts.map((part) => resolve(REPO_ROOT, part))));
  try {
    yield* iterateSessionCaptureRecordsAsync(parts.pipe(createGunzip()), { strict: false });
  } finally {
    parts.destroy();
  }
}

type ServerAdapter = ReturnType<typeof getServerGame>;

interface ReplayState {
  parserState: unknown;
  inContext: boolean;
}

function freshReplayState(adapter: ServerAdapter): ReplayState {
  return { parserState: adapter.createParserState?.() ?? null, inContext: false };
}

function replayStateAfter(adapter: ServerAdapter, state: ReplayState, record: SessionCaptureRecord): ReplayState {
  switch (record.kind) {
    case "segment-boundary":
      return freshReplayState(adapter);
    case "segment-context":
      return { ...state, inContext: true };
    case "segment-context-end":
      return { ...state, inContext: false };
    case "parser-bootstrap":
      return { parserState: adapter.restoreParserCheckpoint!(state.parserState, record.payload), inContext: false };
    default:
      return state;
  }
}

/** Replays capture records the way production replay does: segments reset the parser, context frames are not telemetry. */
async function readStreamedTrace(game: GameId, source: StreamedSource | string, isComplete: TraceComplete): Promise<RecordedTrace> {
  const adapter = getServerGame(game);
  let state = freshReplayState(adapter);
  const recorded = emptyTrace();
  for await (const record of streamedRecords(source)) {
    if (record.kind !== "frame") {
      state = replayStateAfter(adapter, state, record);
      continue;
    }
    const packet = adapter.tryParse(record.frame, state.parserState);
    if (packet && !state.inContext) addPacket(recorded, game, packet);
    if (isComplete(recorded)) break;
  }
  return recorded;
}

async function readIbtTrace(path: string): Promise<RecordedTrace> {
  const recorded = emptyTrace();
  for await (const { packet } of iterateIbtSource(path)) addPacket(recorded, "iracing", packet);
  return recorded;
}

function streamedSourcePresent(source: StreamedSource): boolean {
  const paths = "streamIndex" in source ? [source.streamIndex] : source.streamParts;
  return paths.every((path) => existsSync(resolve(REPO_ROOT, path)));
}

async function fixturePath(source: Exclude<FixtureSource, StreamedSource | { ibt: string }>): Promise<string | null> {
  if ("file" in source) return existsSync(resolve(REPO_ROOT, source.file)) ? resolve(REPO_ROOT, source.file) : null;
  return existsSync(resolve(REPO_ROOT, source.index)) ? await materializeRawFixture(source.index) : null;
}

interface Geometry {
  line: Point[];
  source: "boundary-centerline" | "boundary-midline" | "outline";
}

function midline(left: Point[], right: Point[]): Point[] | null {
  if (left.length !== right.length || left.length < 10) return null;
  return left.map((point, index) => ({ x: (point.x + right[index]!.x) / 2, z: (point.z + right[index]!.z) / 2 }));
}

function loadGeometry(game: GameId, trackId: string, routeId?: string): Geometry | null {
  const provider = getTrackGeometry(game);
  const boundary = provider?.boundaries(trackId, routeId ? { routeId } : undefined) ?? null;
  if (boundary?.centerLine && boundary.centerLine.length >= 10) return { line: boundary.centerLine, source: "boundary-centerline" };
  const middle = boundary ? midline(boundary.leftEdge, boundary.rightEdge) : null;
  if (middle) return { line: middle, source: "boundary-midline" };
  const outline = provider?.outline(trackId) ?? null;
  return outline && outline.length >= 10 ? { line: outline, source: "outline" } : null;
}

function referenceGeometry(slug: string): Geometry | null {
  const centerLine = loadAcEvoSvgBoundaryByName(slug)?.centerLine;
  return centerLine && centerLine.length >= 10 ? { line: centerLine, source: "boundary-centerline" } : null;
}

function lineLengthM(line: Point[]): number {
  return line.reduce((sum, point, index) => {
    const next = line[(index + 1) % line.length]!;
    return sum + Math.hypot(next.x - point.x, next.z - point.z);
  }, 0);
}

function specGeometry(spec: FixtureSpec, trackId: string): Geometry | null {
  return spec.referenceBoundary ? referenceGeometry(spec.referenceBoundary) : loadGeometry(spec.game, trackId, spec.routeId);
}

/** True once the trace covers enough of the reference line to judge it; other recordings are read in full. */
function traceCompletion(spec: FixtureSpec): TraceComplete {
  // A route drive may approach over unrelated road first, and `unmeasurable` claims the whole recording.
  if (spec.unmeasurable || spec.routeId || spec.game === GAME_WITHOUT_WORLD_POSITION) return () => false;
  let targetM: number | undefined;
  return (recorded) => {
    const trackId = spec.trackId ?? recorded.trackId;
    if (!trackId) return false;
    if (targetM === undefined) {
      const geometry = specGeometry(spec, trackId);
      targetM = geometry ? lineLengthM(geometry.line) * TRACE_COVERAGE_LAPS : Number.POSITIVE_INFINITY;
    }
    return recorded.traceDistanceM >= targetM;
  };
}

function compact(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function lookupRealDirection(game: GameId, recorded: RecordedTrace): { entry: RealDirection; name: string } | null {
  const name = [resolveTrackName(recorded.trackId, game), ...recorded.trackLabels].join(" ");
  const entry = REAL_DIRECTION.find((candidate) => candidate.pattern.test(compact(name)));
  return entry ? { entry, name } : null;
}

interface Measurement {
  spec: FixtureSpec;
  skip: string | null;
  fixturePresent: boolean;
  trackName: string;
  real: RealDirection | null;
  geometrySource: Geometry["source"] | null;
  drawn: DrawnDirection | null;
  frame: Frame | null;
  traversal: number;
  fit: OverlayFit | null;
  cornerRatio: number;
  cornerTotal: number;
  traceSamples: number;
  deadReckonedDirections: Array<DrawnDirection | null>;
}

function skipped(spec: FixtureSpec, skip: string, trackName = "", fixturePresent = true): Measurement {
  return {
    spec, skip, fixturePresent, trackName, real: null, geometrySource: null, drawn: null, frame: null,
    traversal: 0, fit: null, cornerRatio: Number.NaN, cornerTotal: 0, traceSamples: 0, deadReckonedDirections: [],
  };
}

async function measure(spec: FixtureSpec): Promise<Measurement> {
  let recorded: RecordedTrace;
  if ("streamIndex" in spec.source || "streamParts" in spec.source) {
    if (!streamedSourcePresent(spec.source)) return skipped(spec, "fixture file not present in this checkout", "", false);
    recorded = await readStreamedTrace(spec.game, spec.source, traceCompletion(spec));
  } else if ("ibt" in spec.source) {
    const path = resolve(REPO_ROOT, spec.source.ibt);
    if (!existsSync(path)) return skipped(spec, "fixture file not present in this checkout", "", false);
    recorded = await readIbtTrace(path);
  } else {
    const path = await fixturePath(spec.source);
    if (!path) return skipped(spec, "fixture file not present in this checkout", "", false);
    recorded = await readTrace(spec.game, path, traceCompletion(spec));
  }
  if (spec.trackId) recorded.trackId = spec.trackId;
  if (!recorded.trackId) return skipped(spec, `recording produced no track id (${recorded.packetCount} packets, ${recorded.sessionCount} sessions, labels ${recorded.trackLabels.join("|")})`);
  const found = lookupRealDirection(spec.game, recorded);
  const trackName = found?.name ?? `${resolveTrackName(recorded.trackId, spec.game)} (id ${recorded.trackId})`;
  const geometry = specGeometry(spec, recorded.trackId);
  if (!geometry) return skipped(spec, `no geometry bundled for ${trackName}`, trackName);

  const hasTrace = spec.game !== GAME_WITHOUT_WORLD_POSITION;
  if (!hasTrace && !found) return skipped(spec, `no telemetry position and no published direction for ${trackName}`, trackName);
  if (hasTrace && recorded.trace.length < MIN_TRACE_SAMPLES) {
    return skipped(spec, `only ${recorded.trace.length} moving telemetry samples`, trackName);
  }
  const drawn = hasTrace ? drawnDirection(geometry.line, recorded.trace) : drawnDirectionFromPointOrder(geometry.line);
  const traversal = hasTrace ? traversalSign(geometry.line, recorded.trace) : 1;
  const slug = found ? findGuideSlug(spec.game, found.entry.slugs) : null;
  const agreement = slug && traversal > 0
    ? cornerAgreement(geometry.line, labelledCorners(spec.game, slug))
    : { agree: 0, total: 0, ratio: Number.NaN };
  const deadReckonedDirections = [...recorded.laps.values()]
    .filter((lap) => lap.x.length > MIN_DEAD_RECKONED_LAP_PACKETS)
    .map((lap) => drawnDirectionFromPointOrder(lap.x.map((x, index) => ({ x, z: lap.z[index]! }))));
  return {
    spec,
    skip: null,
    fixturePresent: true,
    trackName,
    real: found?.entry ?? null,
    geometrySource: geometry.source,
    drawn,
    frame: drawn && found ? (drawn === found.entry.direction ? "canonical" : "mirrored") : null,
    traversal,
    fit: hasTrace ? overlayFit(recorded.trace, geometry.line) : null,
    cornerRatio: agreement.ratio,
    cornerTotal: agreement.total,
    traceSamples: recorded.trace.length,
    deadReckonedDirections,
  };
}

const measurements: Measurement[] = [];
for (const spec of FIXTURES) measurements.push(await measure(spec));

const DECISIVE_CORNER_RATIO = 0.8;
const MIN_CORNERS_FOR_VERDICT = 8;
const MAX_AS_IS_FIT_M = 10;
const MIN_MIRROR_FIT_MULTIPLE = 3;

describe("track geometry handedness ledger", () => {
  for (const measurement of measurements) {
    const { spec } = measurement;
    const label = `${spec.game} ${spec.name}`;

    if (spec.unmeasurable) {
      // Shrink-only: once the fixture becomes measurable its entry must go so the ledger checks it.
      test(`${label} stays unmeasurable: ${spec.unmeasurable}`, () => {
        expect(measurement.skip, "fixture is now measurable; delete its `unmeasurable` reason").not.toBeNull();
      });
      continue;
    }

    if (measurement.skip) {
      // Only an absent fixture may skip; a present fixture that cannot be measured is a regression.
      if (measurement.fixturePresent) test(label, () => { throw new Error(measurement.skip!); });
      else test.skip(`${label}: ${measurement.skip}`, () => {});
      continue;
    }

    const expected = EXPECTED_FRAME;

    if (measurement.real && measurement.deadReckonedDirections.length > 0) {
      test(`${label}: dead-reckoned laps circulate ${measurement.real.direction}, in the canonical frame`, () => {
        expect(new Set(measurement.deadReckonedDirections)).toEqual(new Set([measurement.real!.direction]));
      });
    }

    if (measurement.real) test(`${label} (${measurement.trackName}) draws ${expected}`, () => {
      expect(measurement.drawn, "drawn direction must be measurable").not.toBeNull();
      expect(
        measurement.frame,
        `${measurement.trackName}: real ${measurement.real!.direction} (${measurement.real!.source}); drawn ${measurement.drawn} from ${measurement.geometrySource}`,
      ).toBe(expected);
    });

    if (measurement.fit && spec.overlayExempt) {
      test.skip(`${label}: telemetry overlays ${measurement.geometrySource} without any transform: ${spec.overlayExempt}`, () => {});
    } else if (measurement.fit) {
      test(`${label}: telemetry overlays ${measurement.geometrySource} without any transform`, () => {
        const { asIs, mirroredX, mirroredZ } = measurement.fit!;
        const detail = `asIs=${asIs.toFixed(1)}m mirroredX=${mirroredX.toFixed(1)}m mirroredZ=${mirroredZ.toFixed(1)}m traversal=${measurement.traversal} samples=${measurement.traceSamples}`;
        expect(asIs, detail).toBeLessThan(MAX_AS_IS_FIT_M);
        expect(mirroredX, detail).toBeGreaterThan(asIs * MIN_MIRROR_FIT_MULTIPLE);
        expect(mirroredZ, detail).toBeGreaterThan(asIs * MIN_MIRROR_FIT_MULTIPLE);
      });
    }

    if (measurement.cornerTotal >= MIN_CORNERS_FOR_VERDICT) {
      const ratio = measurement.cornerRatio;
      const decisive = ratio >= DECISIVE_CORNER_RATIO || ratio <= 1 - DECISIVE_CORNER_RATIO;
      if (decisive) {
        test(`${label}: guide left/right corner labels agree with the drawn frame`, () => {
          const detail = `${measurement.cornerTotal} labelled corners, ${(ratio * 100).toFixed(0)}% turn the guide's way`;
          expect(ratio >= DECISIVE_CORNER_RATIO ? "canonical" : "mirrored", detail).toBe(measurement.frame!);
        });
      }
    }
  }

  test("every game has at least one measured fixture", () => {
    const measuredGames = new Set(measurements.filter((measurement) => !measurement.skip).map((measurement) => measurement.spec.game));
    const unmeasured = [...new Set(FIXTURES.map((spec) => spec.game))].filter((game) => !measuredGames.has(game));
    expect(unmeasured, `skipped: ${measurements.filter((m) => m.skip).map((m) => `${m.spec.name}: ${m.skip}`).join("; ")}`).toEqual([]);
  });

  test("every committed recording fixture is in the ledger", () => {
    const listed = Bun.spawnSync(
      ["git", "ls-files", "-z", "--", "*.bin", "*.bin.gz", "*.bin.part*", "*.bin.gz.part*", "*.riqdump", "*.riqdump.gz", "*.riqdump.gz.part*", "*.ibt"],
      { cwd: REPO_ROOT },
    );
    expect(listed.exitCode).toBe(0);
    // Large fixtures are committed as `.partN` pieces of one recording.
    const remote = remoteFixturePaths(REPO_ROOT).filter((path) => /\.(bin|riqdump|ibt)(\.gz)?(\.part\d+)?$/.test(path));
    const committed = [...new Set([...listed.stdout.toString().split("\0").filter(Boolean), ...remote].map((path) => path.replace(/\.part\d+$/, "")))].sort();
    const covered = [...new Set(FIXTURES.flatMap((spec) => committedRecordings(spec.source)))].sort();
    expect(covered).toEqual(committed);
  });
});
