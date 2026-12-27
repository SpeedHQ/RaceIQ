import { memo } from "react";
import { m } from "@raceiq/client-platform/messages";
import { trackRoutePath } from "@raceiq/client-platform/routes/track-routes";
import { useGameId } from "@raceiq/client-platform/stores/game";
import { Button } from "@raceiq/client-ui/button";
import { useNavigate } from "@tanstack/react-router";
import { InlineTrackMap } from "./InlineTrackMap";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";

/** A free-roam map as a card over the track list; selecting it opens the interactive map. Free-roam drives are recordings, not laps. */
export const FreeRoamHero = memo(function FreeRoamHero({ track, mapUrl }: { track: TrackInfo; mapUrl: string }) {
  const gameId = useGameId();
  const navigate = useNavigate();
  const recordings = track.lapCount ?? 0;
  return (
    <Button
      variant="plain"
      size="content"
      type="button"
      data-testid="free-roam-hero"
      onClick={() => {
        if (gameId) void navigate({ to: trackRoutePath(gameId, track.id) as never });
      }}
      className="group relative block aspect-[16/10] w-full overflow-hidden rounded-xl border border-app-border bg-app-surface/40 text-left transition-colors hover:border-app-border-hover"
    >
      <InlineTrackMap src={mapUrl} alt={m.trackdetail_map_alt({ track: track.name, variant: track.variant })} layers="roads" interactive={false} className="absolute inset-0 h-full w-full p-3 opacity-70 transition-opacity group-hover:opacity-100" />
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-app-bg via-app-bg/40 to-transparent" />
      <span data-testid="free-roam-hero-interactive" className="pointer-events-none absolute right-3 top-3 rounded border border-app-border bg-app-bg/80 px-1.5 py-0.5 text-app-label font-medium text-app-text-secondary">{m.trackviewer_free_roam_interactive()}</span>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-4">
        <div className="min-w-0">
          <span className="rounded bg-app-accent/15 px-1.5 py-0.5 text-app-label font-medium uppercase tracking-wider text-app-accent">{m.trackviewer_free_roam()}</span>
          <div className="mt-1.5 truncate text-app-heading font-semibold text-app-text">{track.name}</div>
          <div className="truncate text-app-label text-app-text-muted">
            {track.location && `${track.location} · `}{recordings} {recordings === 1 ? m.trackviewer_recording_singular() : m.trackviewer_recordings()}
          </div>
        </div>
        <span className="shrink-0 text-app-label font-medium text-app-text-secondary group-hover:text-app-text">{m.trackviewer_free_roam_open()} &rarr;</span>
      </div>
    </Button>
  );
});
