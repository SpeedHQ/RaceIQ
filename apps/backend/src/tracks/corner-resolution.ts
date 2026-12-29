import type { GameId } from "@raceiq/shared/games/ids";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { formatTurnNumbers, turnNumbers } from "@raceiq/shared/racing/tracks/segment-label";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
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

/** Convert lap-fraction track segments into the metre-based corner contract. */
export function lapCornersFromSegments(
  segments: readonly NamedSegment[],
  telemetry: readonly TelemetryPacket[],
): Corner[] {
  const distance = lapDistance(telemetry);
  if (distance <= 0) return [];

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
      distanceStart: startFrac * distance,
      distanceEnd: endFrac * distance,
    });
  }
  return corners;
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
  const segmentCorners = lapCornersFromSegments(segments, telemetry);
  if (segmentCorners.length > 0 || !trackIdentity || !gameId) return segmentCorners;
  try {
    return await getCorners(trackIdentity, gameId as GameId, { manualOnly: true });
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
