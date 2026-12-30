import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import type { GameId } from "@raceiq/shared/games/ids";
import { useQuery } from "@tanstack/react-query";
import { photoTransform, type WorldRect } from "./loss-map-geometry";

type PhotoIndex = Partial<Record<string, WorldRect & { file: string }>>;

/** Below the `tracks` key, so an installed game pack loads it again. */
function usePhotoIndex(gameId: GameId): PhotoIndex | null | undefined {
  return useQuery({
    queryKey: [...queryKeys.tracks, "birds-eye", gameId],
    queryFn: async (): Promise<PhotoIndex | null> => {
      const response = await fetch(`/track-birds-eye/${gameId}/index.json`);
      // A game without pictures answers with a 404 or the app's own page. The browser counts an unread answer as still loading.
      const index = await response.json().catch(() => null);
      return response.ok ? index : null;
    },
    staleTime: Infinity,
  }).data;
}

/** The track seen from above, behind a track map. Draws nothing for a track without a picture. */
export function TrackPhoto({ gameId, trackId, view, transition }: {
  gameId: GameId;
  trackId: string | undefined;
  /** World rectangle the map shows. */
  view: WorldRect;
  /** CSS timing the map in front uses to move between views, if it glides. */
  transition?: string;
}) {
  const index = usePhotoIndex(gameId);
  const photo = trackId === undefined ? undefined : index?.[trackId];
  if (!photo) return null;
  return (
    <img
      key={photo.file}
      src={`/track-birds-eye/${gameId}/${photo.file}`}
      alt=""
      aria-hidden
      draggable={false}
      data-testid="track-photo"
      onError={(event) => { event.currentTarget.style.visibility = "hidden"; }}
      className="absolute top-0 left-0 h-auto w-full max-w-none origin-top-left opacity-45"
      style={{ aspectRatio: photo.width / photo.height, transform: photoTransform(photo, view), transition: transition && `transform ${transition}` }}
    />
  );
}
