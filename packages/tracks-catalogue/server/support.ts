import { z } from "zod";
import { autoTrackSegments } from "@raceiq/shared/racing/tracks/curation/generate";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { getLapSummariesByTrack, getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { getTrackOutline as getDbTrackOutline } from "@raceiq/backend-core/db/track-queries";
import {
  getTrackOutlineById,
  getRecordedOutlineById,
  recordLapTraceById,
} from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { loadLabelledSegments } from "@raceiq/shared/racing/tracks/storage/meta";
import { loadSharedOutline } from "@raceiq/shared/racing/tracks/geometry/shared";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { tryGetGame } from "@raceiq/shared/games/registry";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import { getIRacingTrackCalibration } from "./iracing-calibration";
import type { IRacingTrackCalibration } from "@raceiq/shared/racing/tracks/geometry/iracing-reference";
import { getIRacingSvgTrackMap } from "@raceiq/game-iracing/track-map";
import { applyAlignment, computeAlignment } from "@raceiq/shared/racing/tracks/geometry/points";
import { alignIRacingAutoSegmentsToTurnLabels, type IRacingPitLine, type IRacingMapLabel, type IRacingSvgTrackMap } from "@raceiq/game-iracing/track-map-svg";
import { getIRacingTrack } from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";
import { lapPath } from "@raceiq/shared/racing/tracks/path";
import { getLMUTrack } from "@raceiq/game-lmu-metadata/catalog";
import { getLMUTrackOutline } from "@raceiq/game-lmu-metadata/track-boundaries";
import { isAcEvoTouristLayout, parseAcEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { findAcEvoFreeRoamRoute } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";

export const TrackIdParamSchema = z.object({ trackId: z.string().min(1) });
type RecordingProcessingFailure =
  | { status: 409; body: { code: "RECORDING_PROCESSING"; error: string } }
  | { status: 422; body: { code: "RECORDING_PROCESSING_FAILED"; error: string } };

export function recordingProcessingHttpError(processing: readonly ProcessingMetadata[]): RecordingProcessingFailure | undefined {
  const failed = processing.find((item) => item.state === "failed");
  if (failed) {
    return { status: 422, body: { code: "RECORDING_PROCESSING_FAILED", error: failed.error?.trim() || "Recording processing failed" } };
  }
  if (processing.some((item) => item.state === "queued" || item.state === "processing")) {
    return { status: 409, body: { code: "RECORDING_PROCESSING", error: "Recording is queued or processing" } };
  }
}

/** Extract gameId, throwing if missing. Use for endpoints that require game context. */
export function requireGameId(c: { req: { query: (key: string) => string | undefined } }): GameId {
  const raw = c.req.query("gameId");
  const result = GameIdSchema.safeParse(raw);
  if (!result.success) throw new Error(`Invalid gameId: ${raw}`);
  return result.data;
}

/** Sum dx/dz along an outline's points to get its total length in meters. */
export function computeOutlineLength(outline: { x: number; z: number }[] | null | undefined): number {
  if (!outline || outline.length < 2) return 0;
  let length = 0;
  for (let i = 1; i < outline.length; i++) {
    const dx = outline[i].x - outline[i - 1].x;
    const dz = outline[i].z - outline[i - 1].z;
    length += Math.sqrt(dx * dx + dz * dz);
  }
  return length;
}

export function getSharedTrackName(trackId: string, gameId?: string): string | undefined {
  const serverAdapter = gameId ? tryGetServerGame(gameId) : undefined;
  if (serverAdapter?.getSharedTrackName) return serverAdapter.getSharedTrackName(trackId);
  const adapter = gameId ? tryGetGame(gameId) : undefined;
  return adapter?.getSharedTrackName?.(trackId);
}

export interface TrackProjectionGeometry {
  points: { x: number; z: number }[];
  /** Edges of the published map ribbon, in the same frame as projected positions. */
  boundaries: {
    leftEdge: { x: number; z: number }[];
    rightEdge: { x: number; z: number }[];
    centerLine: { x: number; z: number }[];
    pitLane: null;
    coordSystem: "iracing-map";
  } | null;
  source: "official-svg";
  units: "m";
  start: "start-finish";
  direction: "forward";
  calibration: IRacingTrackCalibration | null;
}

export interface ResolvedTrackOutline {
  points: { x: number; z: number }[];
  labels: IRacingMapLabel[];
  recorded: boolean;
  source: "shared" | "official-svg" | "generated" | "bundled" | "recorded" | "free-roam-route" | "none";
  pitLines: IRacingPitLine[];
  closed: boolean;
  projection?: TrackProjectionGeometry | null;
}

export async function resolveIRacingProjection(trackId: string, official: IRacingSvgTrackMap | null): Promise<TrackProjectionGeometry | null> {
  const track = getIRacingTrack(Number(trackId));
  if (!official || !official.startFinishAligned || !official.forwardDirectionKnown || !track?.lengthKm || track.lengthKm <= 0) return null;
  if (official.points.length < 2 || official.points.some(({ x, z }) => !Number.isFinite(x) || !Number.isFinite(z))) return null;
  const closedPoints = [...official.points, official.points[0]];
  const sourceLength = computeOutlineLength(closedPoints);
  if (!Number.isFinite(sourceLength) || sourceLength <= 0) return null;
  const scale = track.lengthKm * 1000 / sourceLength;
  const points = closedPoints.map(({ x, z }) => ({ x: x * scale, z: z * scale }));
  const edges = official.ribbonEdges;
  const validEdges = edges && edges.leftEdge.length === official.points.length && edges.rightEdge.length === official.points.length
    && edges.leftEdge.every(({ x, z }) => Number.isFinite(x) && Number.isFinite(z))
    && edges.rightEdge.every(({ x, z }) => Number.isFinite(x) && Number.isFinite(z));
  const scaleEdge = (edge: { x: number; z: number }[]) => {
    const result = edge.map(({ x, z }) => ({ x: x * scale, z: z * scale }));
    result.push({ ...result[0] });
    return result;
  };
  const calibration = await getIRacingTrackCalibration(trackId, official, points);
  return {
    points,
    boundaries: validEdges ? { leftEdge: scaleEdge(edges.leftEdge), rightEdge: scaleEdge(edges.rightEdge), centerLine: points, pitLane: null, coordSystem: "iracing-map" } : null,
    source: "official-svg",
    units: "m",
    start: "start-finish",
    direction: "forward",
    calibration,
  };
}

function resolveTouristOutline(trackId: string): ResolvedTrackOutline {
  // Tourist has no closed-circuit fallback; missing telemetry means no map.
  const outline = getRecordedOutlineById(trackId, "ac-evo");
  return {
    // Restore raw game coordinates; replay mirrors outline and boundaries together.
    points: outline ? outline.map(({ x, z }) => ({ x: -x, z })) : [],
    labels: [],
    pitLines: [],
    recorded: !!outline,
    source: outline ? "recorded" : "none",
    closed: false,
  };
}

function resolveFreeRoamRouteOutline(trackId: string, routeId: string): ResolvedTrackOutline | null {
  const map = AC_EVO_FREE_ROAM_MAPS.find((entry) => entry.id.toLowerCase() === trackId.toLowerCase());
  const route = map ? findAcEvoFreeRoamRoute(map.key, routeId)?.route : undefined;
  if (!route) return null;
  return {
    // Same raw-coordinate mirroring as the tourist outline, so the shared AC Evo flip draws routes as the route cards do.
    points: route.path.map(({ x, z }) => ({ x: -x, z })),
    labels: [],
    pitLines: [],
    recorded: false,
    source: "free-roam-route",
    closed: false,
  };
}

/**
 * Resolve one renderable outline in quality order. iRacing layouts are kept
 * exact by native TrackID: curated RaceIQ data first, then that layout's
 * official SVG, then a trace generated by RaceIQ's existing lap recorder.
 */
export async function resolveTrackOutline(
  trackId: string,
  gameId: string,
  routeId?: string,
): Promise<ResolvedTrackOutline | null> {
  if (gameId === "ac-evo") {
    if (routeId) return resolveFreeRoamRouteOutline(trackId, routeId);
    const source = parseAcEvoTrackId(trackId);
    if (!source) return null;
    if (isAcEvoTouristLayout(source)) return resolveTouristOutline(trackId);
  }
  const official = gameId === "iracing" ? await getIRacingSvgTrackMap(Number(trackId)) : null;
  const sharedName = getSharedTrackName(trackId, gameId);

  if (gameId === "iracing") {
    if (sharedName) {
      const shared = loadSharedOutline(sharedName);
      const labelledSegments = loadLabelledSegments(sharedName, "iracing");
      if (shared && labelledSegments.length > 0) {
        const alignment = official ? computeAlignment(official.points, shared) : null;
        return {
          points: shared,
          labels: [],
          pitLines: official && alignment
            ? (official.pitLines ?? []).map((line) => ({
                ...line,
                points: line.points.map((point) => applyAlignment(point, alignment)),
              }))
            : [],
          recorded: false,
          source: "shared",
          closed: true,
          projection: await resolveIRacingProjection(trackId, official),
        };
      }
    }
    if (official) {
      return {
        ...official,
        recorded: false,
        source: "official-svg",
        closed: true,
        projection: await resolveIRacingProjection(trackId, official),
      };
    }

    const generated = getRecordedOutlineById(trackId, gameId);
    if (generated) {
      return {
        points: generated,
        labels: [],
        pitLines: [],
        recorded: true,
        source: "generated",
        closed: true,
        projection: null,
      };
    }
  } else {
    const outline = getTrackOutlineById(trackId, gameId, sharedName);
    if (outline) {
      return {
        points: outline,
        labels: [],
        pitLines: [],
        recorded: true,
        source: "bundled",
        closed: true,
      };
    }
  }

  const dbOutline = await getDbTrackOutline(trackId, gameId as GameId);
  if (dbOutline) {
    return {
      points: dbOutline,
      labels: [],
      pitLines: [],
      recorded: true,
      source: "recorded",
      closed: true,
    };
  }

  // Backfill the generated fallback for recordings made before iRacing live
  // map support landed. This still goes through recordLapTraceById(), the same
  // existing generator used at live lap completion.
  if (gameId === "iracing") {
    const laps = await getLapSummariesByTrack(trackId, "iracing");
    for (const lap of laps) {
      if (!lap.isValid) continue;
      const saved = await getLapById(lap.lapId);
      if (!saved?.telemetry || saved.telemetry.length < 50) continue;
      const path = lapPath(saved.telemetry);
      const trace = path.x.map((x, index) => ({
        x,
        z: path.z[index],
      }));
      recordLapTraceById(
        trackId,
        trace,
        trace[0] ?? null,
        saved.telemetry[0]?.Yaw ?? null,
        "iracing",
      );
      const generated = getRecordedOutlineById(trackId, "iracing");
      if (generated) {
        return {
          points: generated,
          labels: [],
          pitLines: [],
          recorded: true,
          source: "generated",
          closed: true,
        };
      }
    }
  }

  return null;
}

// ─── Segment resolution ─────────────────────────────────────────────────────

/**
 * The one place segment fractions come from. Curated shared-meta segments win;
 * otherwise the outline is run through the same auto-detector. Both
 * GET /api/track-sectors/:trackId (track detail) and
 * GET /api/tracks/:trackId/corners (review dashboard / track focus) go
 * through here, so the two pages can never disagree about where a corner
 * starts and ends.
 */
export async function resolveTrackSegments(
  trackId: string,
  gameId: string | undefined,
): Promise<{ segments: NamedSegment[]; totalDist: number; source: "shared" | "auto" | "none" }> {
  if (gameId === "lmu") {
    const track = getLMUTrack(trackId);
    const metaSegments = track?.commonTrackName ? loadLabelledSegments(track.commonTrackName, gameId) : [];
    if (track && metaSegments.length > 0) {
      return { segments: metaSegments, totalDist: track.lengthKm * 1_000, source: "shared" };
    }
    const centerLine = track ? getLMUTrackOutline(track.id) : null;
    if (!centerLine || centerLine.length < 20) return { segments: [], totalDist: 0, source: "none" };
    const result = autoTrackSegments(centerLine);
    return { ...result, source: "auto" };
  }

  const resolved = gameId ? await resolveTrackOutline(trackId, gameId) : null;
  const slug = getSharedTrackName(trackId, gameId);
  const metaSegments = resolved?.closed !== false && slug && gameId ? loadLabelledSegments(slug, gameId) : [];
  if (metaSegments.length > 0) {
    return { segments: metaSegments, totalDist: 0, source: "shared" };
  }

  const outline = resolved?.points ?? null;
  if (!outline || outline.length < 20) return { segments: [], totalDist: 0, source: "none" };

  const result = autoTrackSegments(outline);
  const segments =
    gameId === "iracing" && resolved?.labels.length
      ? alignIRacingAutoSegmentsToTurnLabels(result.segments, outline, resolved.labels)
      : result.segments;
  return { segments, totalDist: result.totalDist, source: "auto" };
}
