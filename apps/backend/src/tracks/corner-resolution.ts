import type { GameId } from "@raceiq/shared/games/ids";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { formatTurnNumbers, turnNumbers } from "@raceiq/shared/racing/tracks/segment-label";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { lapPositions } from "@raceiq/backend-core/db/lap-range";
import { getCorners, saveCorners } from "@raceiq/backend-core/db/track-queries";
import { detectCorners, type Corner } from "@raceiq/backend-core/lap-analysis/corners";
import { resolveTrackSegments } from "@raceiq/tracks-catalogue/server"

function lapDistance(packets: readonly TelemetryPacket[]): number {
  let first: number | undefined;
  let last: number | undefined;
  for (const packet of packets) {
    if (!Number.isFinite(packet.DistanceTraveled)) continue;
    first ??= packet.DistanceTraveled;
    last = packet.DistanceTraveled;
  }
  return first === undefined || last === undefined ? 0 : Math.max(0, last - first);
}

const COMPLETE_LAP_SHARE = 0.99;

interface LapSpan {
  /** Metres between the start line and the first packet. */
  readonly missedMetres: number;
  readonly recordedMetres: number;
  readonly lapMetres: number;
}

/** Places a lap that was recorded only in part on the track, when the game reports its own lap fraction. */
function lapSpan(gameId: string | null | undefined, telemetry: readonly TelemetryPacket[]): LapSpan {
  const recordedMetres = lapDistance(telemetry);
  const complete = { missedMetres: 0, recordedMetres, lapMetres: recordedMetres };
  if (!gameId || recordedMetres <= 0) return complete;

  const fractions = lapPositions(gameId as GameId, { firstDistance: null, lastDistance: null, carriedFrames: null }, "fraction", telemetry);
  let from: { fraction: number; distance: number } | undefined;
  let to: { fraction: number; distance: number } | undefined;
  for (const [index, fraction] of fractions.entries()) {
    const distance = telemetry[index]!.DistanceTraveled;
    // Games clamp positions outside the lap to exactly 0 or 1.
    if (fraction === null || fraction <= 0 || fraction >= 1 || !Number.isFinite(distance)) continue;
    if (from && to && fraction < to.fraction - 0.5) {
      if (to.fraction - from.fraction > 0.5) break;
      from = undefined;
    }
    to = { fraction, distance };
    from ??= to;
  }
  if (!from || !to || to.fraction <= from.fraction || to.distance <= from.distance) return complete;

  const lapMetres = (to.distance - from.distance) / (to.fraction - from.fraction);
  if (recordedMetres >= COMPLETE_LAP_SHARE * lapMetres) return complete;
  const firstDistance = telemetry.find(({ DistanceTraveled }) => Number.isFinite(DistanceTraveled))!.DistanceTraveled;
  return { missedMetres: firstDistance - from.distance + from.fraction * lapMetres, recordedMetres, lapMetres };
}

/** Corner positions count from the first packet; a corner the recording does not fully contain is left out. */
function recordedCorners(corners: readonly Corner[], { missedMetres, recordedMetres, lapMetres }: LapSpan): Corner[] {
  if (recordedMetres === lapMetres) return [...corners];
  return corners
    .map((corner) => ({ ...corner, distanceStart: corner.distanceStart - missedMetres, distanceEnd: corner.distanceEnd - missedMetres }))
    .filter(({ distanceStart, distanceEnd }) => distanceStart >= 0 && distanceEnd <= recordedMetres);
}

/** Convert lap-fraction track segments into the metre-based corner contract. */
export function lapCornersFromSegments(
  segments: readonly NamedSegment[],
  gameId: string | null | undefined,
  telemetry: readonly TelemetryPacket[],
): Corner[] {
  const span = lapSpan(gameId, telemetry);
  if (span.lapMetres <= 0) return [];

  const corners: Corner[] = [];
  for (const segment of segments) {
    if (segment.type !== "corner") continue;
    const startFrac = Math.max(0, Math.min(1, segment.startFrac));
    const endFrac = Math.max(0, Math.min(1, segment.endFrac));
    if (endFrac <= startFrac) continue;

    const numbers = turnNumbers(segment);
    const label = numbers.length > 0
      ? `T${formatTurnNumbers(numbers)}`
      : `T${corners.length + 1}`;
    corners.push({
      index: corners.length,
      label,
      distanceStart: startFrac * span.lapMetres,
      distanceEnd: endFrac * span.lapMetres,
    });
  }
  return recordedCorners(corners, span);
}

/** Resolve game-aware corner and straight segments, including iRacing SVG labels. */
export async function resolveLapSegments(
  trackIdentity: string | null | undefined,
  gameId: string | null | undefined,
): Promise<NamedSegment[]> {
  if (!trackIdentity || !gameId) return [];
  try {
    return (await resolveTrackSegments(trackIdentity, gameId)).segments;
  } catch {
    return [];
  }
}

/** Official-label-aligned segments win, then manually curated corners; empty when the track has neither. */
export async function resolveCuratedLapCorners(
  trackIdentity: string | null | undefined,
  gameId: string | null | undefined,
  telemetry: readonly TelemetryPacket[],
  options: { segments?: readonly NamedSegment[] } = {},
): Promise<Corner[]> {
  const segments = options.segments ?? await resolveLapSegments(trackIdentity, gameId);
  const segmentCorners = lapCornersFromSegments(segments, gameId, telemetry);
  if (segmentCorners.length > 0 || !trackIdentity || !gameId) return segmentCorners;
  try {
    return recordedCorners(await getCorners(trackIdentity, gameId as GameId, { manualOnly: true }), lapSpan(gameId, telemetry));
  } catch {
    return [];
  }
}

/** Curated corners, then detection from this lap's telemetry. Persisted auto-detections are ignored. */
export async function resolveLapCorners(
  trackIdentity: string | null | undefined,
  gameId: string | null | undefined,
  telemetry: TelemetryPacket[],
  options: { saveDetected?: boolean; segments?: readonly NamedSegment[] } = {},
): Promise<Corner[]> {
  const curated = await resolveCuratedLapCorners(trackIdentity, gameId, telemetry, options);
  if (curated.length > 0) return curated;

  const detected = detectCorners(telemetry);
  if (options.saveDetected && detected.length > 0 && trackIdentity && gameId) {
    try {
      await saveCorners(trackIdentity, detected, gameId as GameId, true);
    } catch {
      // A concurrent insert is harmless; return the in-memory detection.
    }
  }
  return detected;
}
