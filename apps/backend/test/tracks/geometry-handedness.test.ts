import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { readAMS2DumpFrames } from "@raceiq/capture-formats/ams2/dump";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { resolveTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { ams2ServerAdapter } from "@raceiq/game-ams2";
import { acEvoRecordingSupport } from "@raceiq/game-ac-evo/test-support/recordings";
import { accRecordingSupport } from "@raceiq/game-acc/test-support/recordings";
import { f1RecordingSupport } from "@raceiq/game-f1-2025/test-support/recordings";
import { fmRecordingSupport } from "@raceiq/game-fm-2023/test-support/recordings";
import { iracingRecordingSupport } from "@raceiq/game-iracing/test-support/recordings";
import { lmuRecordingSupport } from "@raceiq/game-lmu/test-support/recordings";
import { getTrackGeometry } from "@raceiq/tracks-catalogue/server/track-geometry";
import type { GameId } from "@raceiq/shared/games/ids";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { materializeRawFixture } from "@raceiq/test-support/data/materialize-recording-fixtures";
import { readSessionPackets } from "@raceiq/test-support/recordings/session-frames";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { parseDump, type RecordingGameSupport } from "@raceiq/test-support/recordings/parse-dump";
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
import { initServerGameAdapters } from "../../src/games/init";

initGameAdapters();
initServerGameAdapters();

type Frame = "canonical" | "mirrored";

/**
 * Handedness ledger: the frame each game's telemetry AND bundled geometry are drawn in TODAY when
 * plotted as X right / Z down with no flip. "canonical" = the drawn circuit has the real circuit's
 * direction (a real clockwise circuit draws clockwise); "mirrored" = it draws reversed.
 *
 * Measured by the audit (docs/plans/track-geometry-provider-contract.md, D3 table):
 *   fm-2023 mirrored (Road America x2, Brands Hatch drawn CCW), f1-2025 mirrored (Lusail, Hermanos
 *   Rodriguez drawn CCW), acc canonical (Brands Hatch CW), ac-evo canonical (Brands Hatch CW).
 * Measured by this test: lmu (Bahrain Paddock drawn CCW), ams2 (Brands Hatch Indy drawn CCW), iracing (below).
 *   lmu     mirrored
 *   ams2    mirrored  Project CARS 2 left-handed world, game adapter has sceneFlipX: true
 *   iracing mirrored  telemetry carries no world position, so only the bundled official outline is audited. Point order alone cannot
 *                     tell a mirrored map from a reversed one, so chirality was cross-checked by best-fit rotation against the
 *                     FM 2023 Daytona and Road America centerlines (FM is mirrored): iRacing matched them unmirrored (misfit 0.01 vs 0.24).
 * Frame fixes later flip a single entry here, in the same change that flips the code.
 */
const EXPECTED_FRAME: Record<GameId, Frame> = {
  "fm-2023": "mirrored",
  "f1-2025": "mirrored",
  acc: "canonical",
  "ac-evo": "canonical",
  lmu: "mirrored",
  ams2: "mirrored",
  iracing: "mirrored",
};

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
];

const SESSIONS = "packages/test-fixtures/artifacts/sessions";
const REPO_ROOT = resolve(import.meta.dir, "../../../..");

type FixtureSource = { file: string } | { index: string };

interface FixtureSpec {
  game: GameId;
  name: string;
  source: FixtureSource;
  /** Fixture track ids that are synthetic and absent from the game catalog; resolved to the real catalog id by track name. */
  trackId?: string;
}

const FIXTURES: FixtureSpec[] = [
  { game: "fm-2023", name: "fm-2023-2026-04-09T21-53-00-102Z", source: { file: `${SESSIONS}/fm-2023-2026-04-09T21-53-00-102Z.bin.gz` } },
  { game: "fm-2023", name: "fm-2023-2026-04-09T21-55-03-186Z", source: { index: `${SESSIONS}/fm-2023-2026-04-09T21-55-03-186Z/fixture.json` } },
  { game: "fm-2023", name: "fm-2023-with-pitting", source: { index: `${SESSIONS}/fm-2023-with-pitting/fixture.json` } },
  { game: "f1-2025", name: "f1-2025-2026-04-09T21-34-10-190Z", source: { file: `${SESSIONS}/f1-2025-2026-04-09T21-34-10-190Z.bin.gz` } },
  { game: "f1-2025", name: "f1-2025-2026-04-22T11-42-43-029Z", source: { index: `${SESSIONS}/f1-2025-2026-04-22T11-42-43-029Z/fixture.json` } },
  { game: "acc", name: "acc-2026-04-12T21-16-07-841Z", source: { file: `${SESSIONS}/acc-2026-04-12T21-16-07-841Z.bin.gz` } },
  { game: "ac-evo", name: "session-ac-evo-mid-2026-04-21T20-24-34-810Z", source: { index: `${SESSIONS}/session-ac-evo-mid-2026-04-21T20-24-34-810Z/fixture.json` } },
  { game: "lmu", name: "lmu-2026-09-19T20-09-44-686Z", source: { file: "packages/game-lmu/test/fixtures/laps/lmu-2026-09-19T20-09-44-686Z.bin.gz" } },
  { game: "ams2", name: "ams2-time-trial", source: { file: `${SESSIONS}/ams2-time-trial.bin.gz` } },
  { game: "ams2", name: "ams2-qualifying", source: { file: `${SESSIONS}/ams2-qualifying.bin.gz` } },
  { game: "iracing", name: "iracing-daytona-am-vantage-gt3-pit", source: { file: `${SESSIONS}/iracing-daytona-am-vantage-gt3-pit.bin.gz` } },
  { game: "iracing", name: "iracing-road-america-gt3", source: { index: `${SESSIONS}/iracing-road-america-gt3/fixture.json` }, trackId: "18" },
];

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

const RECORDING_SUPPORT: Record<GameId, RecordingGameSupport> = {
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

interface RecordedTrace {
  trackId: string;
  trackLabels: string[];
  trace: Point[];
  packetCount: number;
  sessionCount: number;
}

async function readTrace(game: GameId, path: string): Promise<RecordedTrace> {
  const dump = await parseDump(RECORDING_SUPPORT[game], path);
  const sessionCapture = dump.rawPackets.length === 0;
  const packets = sessionCapture ? readSessionPackets(path, getServerGame(game)) : dump.rawPackets;
  const trace: Point[] = [];
  const trackLabels = new Set<string>();
  if (dump.trackName) trackLabels.add(dump.trackName);
  let trackId = dump.sessions.find((session) => session.trackId)?.trackId ?? "";
  for (const packet of packets) {
    if (!trackId && packet.trackId) trackId = packet.trackId;
    for (const label of [packet.ams2?.trackName, packet.lmu?.trackName]) if (label) trackLabels.add(label);
    if (game === GAME_WITHOUT_WORLD_POSITION) continue;
    const { PositionX: x, PositionZ: z, Speed: speed } = packet;
    if (!Number.isFinite(x) || !Number.isFinite(z) || (x === 0 && z === 0) || !(speed > MIN_SPEED_MS)) continue;
    const last = trace[trace.length - 1];
    if (last && Math.hypot(x - last.x, z - last.z) < MIN_SAMPLE_SPACING_M) continue;
    trace.push({ x, z });
  }
  return { trackId, trackLabels: [...trackLabels], trace, packetCount: packets.length, sessionCount: dump.sessions.length };
}

async function fixturePath(source: FixtureSource): Promise<string | null> {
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

function loadGeometry(game: GameId, trackId: string): Geometry | null {
  const provider = getTrackGeometry(game);
  const boundary = provider?.boundaries(trackId) ?? null;
  if (boundary?.centerLine && boundary.centerLine.length >= 10) return { line: boundary.centerLine, source: "boundary-centerline" };
  const middle = boundary ? midline(boundary.leftEdge, boundary.rightEdge) : null;
  if (middle) return { line: middle, source: "boundary-midline" };
  const outline = provider?.outline(trackId) ?? null;
  return outline && outline.length >= 10 ? { line: outline, source: "outline" } : null;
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
  trackName: string;
  real: RealDirection | null;
  geometry: Geometry | null;
  drawn: DrawnDirection | null;
  frame: Frame | null;
  traversal: number;
  fit: OverlayFit | null;
  cornerRatio: number;
  cornerTotal: number;
  traceSamples: number;
}

function skipped(spec: FixtureSpec, skip: string, trackName = ""): Measurement {
  return {
    spec, skip, trackName, real: null, geometry: null, drawn: null, frame: null,
    traversal: 0, fit: null, cornerRatio: Number.NaN, cornerTotal: 0, traceSamples: 0,
  };
}

async function measure(spec: FixtureSpec): Promise<Measurement> {
  const path = await fixturePath(spec.source);
  if (!path) return skipped(spec, "fixture file not present in this checkout");
  const recorded = await readTrace(spec.game, path);
  if (spec.trackId) recorded.trackId = spec.trackId;
  if (!recorded.trackId) return skipped(spec, `recording produced no track id (${recorded.packetCount} packets, ${recorded.sessionCount} sessions, labels ${recorded.trackLabels.join("|")})`);
  const found = lookupRealDirection(spec.game, recorded);
  if (!found) return skipped(spec, `no published direction for track "${resolveTrackName(recorded.trackId, spec.game)}" (id ${recorded.trackId})`);
  const geometry = loadGeometry(spec.game, recorded.trackId);
  if (!geometry) return skipped(spec, `no geometry bundled for ${found.name} (id ${recorded.trackId})`, found.name);

  const hasTrace = spec.game !== GAME_WITHOUT_WORLD_POSITION;
  if (hasTrace && recorded.trace.length < MIN_TRACE_SAMPLES) {
    return skipped(spec, `only ${recorded.trace.length} moving telemetry samples`, found.name);
  }
  const drawn = hasTrace ? drawnDirection(geometry.line, recorded.trace) : drawnDirectionFromPointOrder(geometry.line);
  const traversal = hasTrace ? traversalSign(geometry.line, recorded.trace) : 1;
  const slug = findGuideSlug(spec.game, found.entry.slugs);
  const agreement = slug && traversal > 0
    ? cornerAgreement(geometry.line, labelledCorners(spec.game, slug))
    : { agree: 0, total: 0, ratio: Number.NaN };
  return {
    spec,
    skip: null,
    trackName: found.name,
    real: found.entry,
    geometry,
    drawn,
    frame: drawn ? (drawn === found.entry.direction ? "canonical" : "mirrored") : null,
    traversal,
    fit: hasTrace ? overlayFit(recorded.trace, geometry.line) : null,
    cornerRatio: agreement.ratio,
    cornerTotal: agreement.total,
    traceSamples: recorded.trace.length,
  };
}

const measurements: Measurement[] = [];
for (const spec of FIXTURES) measurements.push(await measure(spec));

console.log(
  measurements
    .map((m) => m.skip
      ? `${m.spec.game} ${m.spec.name}: SKIP ${m.skip}`
      : `${m.spec.game} ${m.spec.name} | ${m.trackName} | real ${m.real!.direction} drawn ${m.drawn} (${m.frame}) src=${m.geometry!.source} travel=${m.traversal} corners=${m.cornerTotal}@${m.cornerRatio.toFixed(2)} fit=${m.fit ? `${m.fit.asIs.toFixed(1)}/${m.fit.mirroredX.toFixed(1)}/${m.fit.mirroredZ.toFixed(1)}` : "n/a"}`)
    .join("\n"),
);

const DECISIVE_CORNER_RATIO = 0.8;
const MIN_CORNERS_FOR_VERDICT = 8;
const MAX_AS_IS_FIT_M = 10;
const MIN_MIRROR_FIT_MULTIPLE = 3;

describe("track geometry handedness ledger", () => {
  for (const measurement of measurements) {
    const { spec } = measurement;
    const label = `${spec.game} ${spec.name}`;

    if (measurement.skip) {
      test.skip(`${label}: ${measurement.skip}`, () => {});
      continue;
    }

    const expected = EXPECTED_FRAME[spec.game];

    test(`${label} (${measurement.trackName}) draws ${expected}`, () => {
      expect(measurement.drawn, "drawn direction must be measurable").not.toBeNull();
      expect(
        measurement.frame,
        `${measurement.trackName}: real ${measurement.real!.direction} (${measurement.real!.source}); drawn ${measurement.drawn} from ${measurement.geometry!.source}`,
      ).toBe(expected);
    });

    if (measurement.fit) {
      test(`${label}: telemetry overlays ${measurement.geometry!.source} without any transform`, () => {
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
    const unmeasured = (Object.keys(EXPECTED_FRAME) as GameId[]).filter((game) => !measuredGames.has(game));
    expect(unmeasured, `skipped: ${measurements.filter((m) => m.skip).map((m) => `${m.spec.name}: ${m.skip}`).join("; ")}`).toEqual([]);
  });
});
