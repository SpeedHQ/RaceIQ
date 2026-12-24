import { CompactTrackOutline } from "@/components/SessionRecap";
import { useTrackOutline } from "@/hooks/track-queries";

export function SessionTrackOutline({ trackId, className }: { trackId: string; className?: string }) {
  const { data } = useTrackOutline(trackId);
  return <CompactTrackOutline outlineData={data ?? undefined} className={className} padding={0.03} />;
}
