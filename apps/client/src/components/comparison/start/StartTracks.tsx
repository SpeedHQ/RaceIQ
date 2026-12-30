import { m } from "@raceiq/client-platform/messages";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import { Search } from "lucide-react";
import { useState } from "react";
import { FOCUS, PRESSABLE } from "@/components/logbook/styles";
import { TrackThumb } from "@/components/logbook/TrackMaps";

export interface StartTrack {
  id: string;
  name: string;
  lapCount: number;
  info: TrackInfo | undefined;
}

/** The tracks with laps to compare: a list, or a strip on narrow pages. */
export function StartTracks({ gameId, tracks, selectedId, onSelect }: { gameId: GameId; tracks: readonly StartTrack[]; selectedId: string; onSelect: (trackId: string) => void }) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const found = needle ? tracks.filter((track) => track.name.toLowerCase().includes(needle)) : tracks;
  return (
    <section aria-label={m.label_tracks()} className="flex min-h-0 min-w-0 flex-col rounded-app-card bg-app-card px-2 pt-4 pb-2">
      <h2 className="px-2.5 text-app-title leading-6 font-semibold">{m.label_tracks()}</h2>
      <label className="mx-2 mt-2 mb-2 flex h-10 shrink-0 items-center gap-2.5 rounded-full bg-app-card-raised px-4 text-app-text-secondary focus-within:outline-2 focus-within:outline-app-accent">
        <Search aria-hidden="true" className="size-4 shrink-0" />
        <input type="search" aria-label={m.logbook_search_tracks()} placeholder={m.logbook_search_tracks()} value={query} onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            const first = found[0];
            if (event.key === "Enter" && first) onSelect(first.id);
          }}
          className="w-full min-w-0 bg-transparent text-app-subtext text-app-text outline-none placeholder:text-app-text-secondary" />
      </label>
      {found.length === 0 && <p role="status" className="px-2.5 py-3 text-app-subtext text-app-text-secondary">{m.compare_start_no_track()}</p>}
      <ul className="flex min-h-0 gap-1 overflow-x-auto [scrollbar-width:thin] @5xl/workspace:flex-col @5xl/workspace:overflow-x-hidden @5xl/workspace:overflow-y-auto">
        {found.map(({ id, name, lapCount, info }) => (
          <li key={id} className="shrink-0">
            <button type="button" aria-current={id === selectedId || undefined} onClick={() => onSelect(id)}
              className={`grid min-h-[62px] w-[208px] grid-cols-[52px_minmax(0,1fr)] items-center gap-x-3 rounded-[15px] px-2.5 py-2 @5xl/workspace:w-full ${PRESSABLE} ${FOCUS} ${id === selectedId ? "bg-app-selected" : "hover:bg-app-card-raised"}`}>
              <span>{info && <TrackThumb gameId={gameId} track={info} width={52} height={44} strokeWidth={2} padding={2} />}</span>
              <span className="min-w-0">
                <b className="line-clamp-2 text-app-subtext leading-tight font-medium">{name}</b>
                <span className="block text-app-detail text-app-text-secondary">{lapCount} {m.pitwindow_laps()}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
