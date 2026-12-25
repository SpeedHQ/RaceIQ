import { useTrackOutline } from "@raceiq/client-platform/hooks/track-queries";
import { pointBounds } from "@raceiq/shared/racing/tracks/projection";

type TrackPoint = { x: number; z: number };
type TrackOutline = TrackPoint[] | { points?: TrackPoint[] };

function compactTrackPoints(outlineData: TrackOutline | undefined, padding: number): { points: { x: number; z: number }[]; viewBox: string } | null {
  const points = (Array.isArray(outlineData) ? outlineData : outlineData?.points ?? []).filter(
    (point) => Number.isFinite(point.x) && Number.isFinite(point.z),
  );
  const bounds = points.length < 3 ? null : pointBounds(points);
  if (!bounds) return null;
  const { minX, maxX, minZ, maxZ } = bounds;
  if (maxX <= minX || maxZ <= minZ) return null;
  const pad = Math.max(maxX - minX, maxZ - minZ) * padding;
  return { points, viewBox: `${minX - pad} ${minZ - pad} ${maxX - minX + pad * 2} ${maxZ - minZ + pad * 2}` };
}

function CompactTrackOutline({ outlineData, className = "h-12 w-16 shrink-0 text-app-text", padding = 0 }: { outlineData?: TrackOutline; className?: string; padding?: number }) {
  const track = compactTrackPoints(outlineData, padding);
  if (!track) return null;
  return (
    <svg aria-hidden="true" viewBox={track.viewBox} preserveAspectRatio="xMidYMid meet" className={`overflow-visible ${className}`}>
      <polyline points={track.points.map((point) => `${point.x},${point.z}`).join(" ")} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function SessionTrackOutline({ trackId, routeId, className }: { trackId: string; routeId?: string; className?: string }) {
  const { data } = useTrackOutline(trackId, undefined, routeId);
  return <CompactTrackOutline outlineData={data ?? undefined} className={className} padding={0.03} />;
}
