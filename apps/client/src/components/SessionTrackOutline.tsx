import { CompactTrackOutline } from "@/components/SessionRecap";
import { useTrackOutline } from "@raceiq/client-platform/hooks/track-queries";

export function SessionTrackOutline({ trackId, routeId, className }: { trackId: string; routeId?: string; className?: string }) {
  const { data } = useTrackOutline(trackId, undefined, routeId);
  return <CompactTrackOutline outlineData={data ?? undefined} className={className} padding={0.03} />;
}
