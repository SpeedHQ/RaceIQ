import { useMemo } from "react";
import { useTrackOutline } from "@raceiq/client-platform/hooks/track-queries";
import type { GameId } from "@raceiq/shared/games/ids";

const SIZE = 56;
const INSET = 2;
/** Points closer than this, in pixels, cannot be told apart. */
const MIN_POINT_GAP = 0.4;

export function outlineDrawing(points: readonly { x: number; z: number }[]): { path: string; width: number; height: number } | null {
  let [minX, maxX, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const { x, z } of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const range = Math.max(maxX - minX, maxZ - minZ);
  if (points.length < 2 || !(range > 0)) return null;
  const scale = (SIZE - 2 * INSET) / range;
  let path = "";
  let [lastX, lastY] = [Infinity, Infinity];
  for (const point of points) {
    const x = INSET + (point.x - minX) * scale;
    const y = INSET + (point.z - minZ) * scale;
    if (Math.hypot(x - lastX, y - lastY) < MIN_POINT_GAP) continue;
    path += `${path ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    [lastX, lastY] = [x, y];
  }
  return { path, width: (maxX - minX) * scale + 2 * INSET, height: (maxZ - minZ) * scale + 2 * INSET };
}

/** A small line drawing of the track, or nothing when the game has no outline of it. */
export function SetupTrackOutline({ gameId, trackId }: { gameId: GameId; trackId: string }) {
  const { data } = useTrackOutline(trackId, gameId);
  const outline = useMemo(() => {
    const points = Array.isArray(data) ? data : data?.points;
    const drawing = points ? outlineDrawing(points) : null;
    if (!drawing) return null;
    return { ...drawing, closed: Array.isArray(data) || data?.closed !== false };
  }, [data]);
  if (!outline) return null;
  return (
    <svg aria-hidden="true" data-testid="setup-track-outline" width={outline.width} height={outline.height} viewBox={`0 0 ${outline.width} ${outline.height}`} className="block shrink-0">
      <path d={outline.closed ? `${outline.path}Z` : outline.path} fill="none" stroke="var(--app-text)" strokeWidth={1.6} strokeLinejoin="round" />
    </svg>
  );
}
