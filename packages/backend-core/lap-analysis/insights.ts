import type { GameId } from "@raceiq/shared/games/ids";
import { RACING_LINE_SEMANTIC_ID, TRACK_BOUNDARY_SEMANTIC_ID, type LapAnalysisContext, type RacingLineReference, type TrackBoundaryReference } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { getTrackBoundariesById } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { generatedRacelineKey, getGeneratedRaceline } from "@raceiq/game-catalogs/racing/tracks/geometry/generated-raceline";
import { getLMUTrackBoundaries } from "@raceiq/game-lmu-metadata/track-boundaries";
import { getBundledTrackName, loadBundledPointCsvByName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { loadLabelledSegments } from "@raceiq/shared/racing/tracks/storage/meta";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { TelemetryFrameView } from "@raceiq/shared/telemetry/resolver/contracts";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import { getRacingLineCache } from "@raceiq/db/racing-line-cache-queries";
import { PersonalRacingLineSchema, RACING_LINE_GAMES } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { RACING_LINE_ALGORITHM_VERSION } from "../racing-line/version";

type GeneratedRacingLineReference = Extract<RacingLineReference, { source: "generated" }>;

/**
 * Persisted static-insight contract. Bump whenever detector output changes.
 * Rows written by older versions are recomputed lazily or by the backfill route.
 */
export const STATIC_LAP_ANALYSIS_VERSION = 18;

/** Games whose bundled track edges are verified to share telemetry coordinates. */
const TRACK_BOUNDARY_GAMES: Partial<Record<GameId, true>> = { "acc": true, "ac-evo": true, "fm-2023": true };

export function resolveTrackBoundaryReference(gameId: GameId, trackId: string | null | undefined): TrackBoundaryReference {
  if (!TRACK_BOUNDARY_GAMES[gameId]) return { semanticId: TRACK_BOUNDARY_SEMANTIC_ID, source: "unavailable", reason: "unverified-game" };
  if (!trackId) return { semanticId: TRACK_BOUNDARY_SEMANTIC_ID, source: "unavailable", reason: "missing-track-identity" };
  const boundary = getTrackBoundariesById(trackId, gameId);
  return boundary
    ? { semanticId: TRACK_BOUNDARY_SEMANTIC_ID, source: "track-data", corridor: { leftEdge: boundary.leftEdge, rightEdge: boundary.rightEdge, pitLane: boundary.pitLane } }
    : { semanticId: TRACK_BOUNDARY_SEMANTIC_ID, source: "unavailable", reason: "missing-track-data" };
}

export function resolveLapSegments(gameId: GameId, trackId: string | null | undefined): NamedSegment[] {
  if (!trackId) return [];
  const name = tryGetServerGame(gameId)?.getSharedTrackName?.(trackId) ?? trackId;
  return name && /^[a-z0-9_-]+$/i.test(name) ? loadLabelledSegments(name, gameId) : [];
}

export async function loadGeneratedRacingLineReference(gameId: GameId, trackId: string | null | undefined, carId: string | null | undefined): Promise<GeneratedRacingLineReference | undefined> {
  if (!trackId || !carId) return undefined;
  const row = await getRacingLineCache(gameId, trackId, carId);
  if (!row || row.algorithmVersion !== RACING_LINE_ALGORITHM_VERSION) return undefined;
  let payload: unknown;
  try { payload = JSON.parse(row.payload); } catch { return undefined; }
  const parsed = PersonalRacingLineSchema.safeParse(payload);
  if (!parsed.success || parsed.data.status !== "ready") return undefined;
  return {
    semanticId: RACING_LINE_SEMANTIC_ID,
    source: "generated",
    points: parsed.data.line.points.map(([x, z]) => ({ x, z })),
  };
}

/** The committed minimum-curvature line on the edges the app serves for this track. */
export function resolveMinimumCurvatureRacingLineReference(gameId: GameId, trackId: string | null | undefined): RacingLineReference {
  if (!trackId) return { semanticId: RACING_LINE_SEMANTIC_ID, source: "unavailable", reason: "missing-track-identity" };
  const boundary = !(RACING_LINE_GAMES as readonly string[]).includes(gameId) ? null : gameId === "lmu" ? getLMUTrackBoundaries(trackId) : getTrackBoundariesById(trackId, gameId);
  const key = boundary && generatedRacelineKey(gameId, trackId);
  const points = boundary && key ? getGeneratedRaceline(gameId, key, boundary.leftEdge, boundary.rightEdge) : null;
  return points && points.length >= 20
    ? { semanticId: RACING_LINE_SEMANTIC_ID, source: "minimum-curvature", points }
    : { semanticId: RACING_LINE_SEMANTIC_ID, source: "unavailable", reason: "missing-track-data" };
}

export function resolveRacingLineReference(gameId: GameId, trackId: string | null | undefined, generated?: GeneratedRacingLineReference): RacingLineReference {
  if (!trackId) {
    return {
      semanticId: RACING_LINE_SEMANTIC_ID,
      source: "unavailable",
      reason: "missing-track-identity",
    };
  }

  const name = tryGetServerGame(gameId)?.getSharedTrackName?.(trackId)
    ?? (Number.isInteger(Number(trackId)) ? getBundledTrackName(gameId, Number(trackId)) : undefined)
    ?? trackId;
  const points = name ? loadBundledPointCsvByName(name, gameId, "raceline") : null;
  if (points && points.length >= 20) {
    return {
      semanticId: RACING_LINE_SEMANTIC_ID,
      source: "track-data",
      points,
    };
  }
  return generated ?? {
    semanticId: RACING_LINE_SEMANTIC_ID,
    source: "unavailable",
    reason: "missing-track-data",
  };
}


export function resolveLapAnalysisContext(gameId: GameId, trackId: string | null | undefined, packets: readonly TelemetryPacket[], generatedLine?: GeneratedRacingLineReference): LapAnalysisContext {
  const context: LapAnalysisContext = {
    racingLine: resolveRacingLineReference(gameId, trackId, generatedLine),
    trackBoundaries: resolveTrackBoundaryReference(gameId, trackId),
    segments: resolveLapSegments(gameId, trackId),
  };
  const resolver = compileTelemetryResolver({ simulator: gameId, requested: [
    { semanticId: "electronics.tc-active" },
    { semanticId: "electronics.tc-intervention" },
  ] });
  const activeSlot = resolver.slot("electronics.tc-active");
  const interventionSlot = resolver.slot("electronics.tc-intervention");
  let activeValues: (boolean | undefined)[] | undefined;
  let interventionValues: (number | undefined)[] | undefined;
  let frame: TelemetryFrameView | undefined;
  for (let index = 0; index < packets.length; index++) {
    const packet = packets[index];
    frame = resolver.createFrameView(packet, { timestamp: { domain: "session", milliseconds: packet.TimestampMS }, updateSequence: BigInt(index) }, frame);
    const active = frame.readBoolean(activeSlot);
    const intervention = frame.readNumber(interventionSlot);
    if (active !== undefined) (activeValues ??= new Array(packets.length))[index] = active;
    if (intervention !== undefined) (interventionValues ??= new Array(packets.length))[index] = intervention;
  }
  context.tractionControlActive = activeValues;
  context.tractionControlIntervention = interventionValues;
  return context;
}
