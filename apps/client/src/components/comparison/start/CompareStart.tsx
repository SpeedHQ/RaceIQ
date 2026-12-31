import { useTracks } from "@raceiq/client-platform/hooks/catalog-queries";
import { m } from "@raceiq/client-platform/messages";
import { getGame } from "@raceiq/shared/games/registry";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { FOCUS } from "@/components/logbook/styles";
import type { SelectionChoices } from "../compare-track-groups";
import { PairTrackMap } from "./PairTrackMap";
import { StartFilters } from "./StartFilters";
import { sectorCount, StartLapList } from "./StartLapList";
import { StartPair } from "./StartPair";
import { type StartTrack, StartTracks } from "./StartTracks";
import { fastestLap, filteredLaps, isFiltered, isOthersLap, type LapOwner, type LapPair, type LapSort, NO_FILTERS, ownedBy, pickLap } from "./start-laps";

const IMPORT_LINK = `inline-flex h-[38px] items-center rounded-full bg-app-card-raised px-4 text-app-detail font-medium hover:bg-app-selected ${FOCUS}`;

function ImportLink({ gameId }: { gameId: GameId }) {
  return <Link to="/$gameid/sessions" params={{ gameid: getGame(gameId).routePrefix }} className={IMPORT_LINK}>{m.compare_start_import()}</Link>;
}

const newestTrack = (laps: readonly LapMeta[]) => laps.reduce<LapMeta | null>((newest, lap) => (!newest || lap.createdAt > newest.createdAt ? lap : newest), null)?.trackId ?? null;

type TrackGroup = SelectionChoices["trackGroups"][number];

/** The track of the link, or else the one driven last. */
function shownGroup(groups: readonly TrackGroup[], linkedTrack: string | null, laps: readonly LapMeta[]): TrackGroup | undefined {
  const trackId = linkedTrack ?? newestTrack(ownedBy(laps, "mine")) ?? newestTrack(laps);
  return groups.find((group) => group.trackId === trackId) ?? groups[0];
}

function Header({ children }: { children?: ReactNode }) {
  return (
    <header data-compare-page-header="" className="grid min-w-0 shrink-0 grid-cols-1 items-center gap-x-[14px] gap-y-2.5 @5xl/workspace:grid-cols-[250px_minmax(0,1fr)]">
      <h1 className="text-app-visualization-emphasis leading-none font-semibold tracking-tight">{m.label_compare()}</h1>
      {children}
    </header>
  );
}

const PAGE = "flex min-h-full min-w-0 flex-col gap-[14px] p-4 text-app-text @5xl/workspace:h-full @5xl/workspace:min-h-0 @5xl/workspace:overflow-hidden @5xl/workspace:p-7";

/** Compare before a pair of laps is open: a track, its laps, and the two that are picked. */
export function CompareStart({ gameId, laps, loading, failed, onRetry, choices, linkedTrack, pair, onTrackChange, onPairChange, onCompare, onOpponents }: {
  gameId: GameId;
  laps: readonly LapMeta[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  choices: Pick<SelectionChoices, "trackGroups" | "carNames">;
  linkedTrack: string | null;
  pair: LapPair;
  onTrackChange: (trackId: string) => void;
  onPairChange: (pair: LapPair, trackId: string) => void;
  onCompare: () => void;
  onOpponents?: () => void;
}) {
  const { trackGroups, carNames } = choices;
  const { data: tracks } = useTracks();
  const [chosenOwner, setOwner] = useState<LapOwner | null>(null);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [sort, setSort] = useState<LapSort>("newest");
  const owner = chosenOwner ?? (laps.some((lap) => !isOthersLap(lap)) ? "mine" : "all");
  const group = shownGroup(trackGroups, linkedTrack, laps);
  const infoById = useMemo(() => new Map(tracks?.map((track) => [String(track.id), track])), [tracks]);
  const listed = useMemo(() => trackGroups.map(({ trackId, trackName, laps: trackLaps }): StartTrack => ({ id: trackId, name: trackName, lapCount: ownedBy(trackLaps, owner).length, info: infoById.get(trackId) })), [trackGroups, owner, infoById]);
  const owned = useMemo(() => ownedBy(group?.laps ?? [], owner), [group, owner]);
  const shown = useMemo(() => filteredLaps(owned, filters), [owned, filters]);
  const bestTime = useMemo(() => fastestLap(owned)?.lapTime ?? null, [owned]);
  const sectors = useMemo(() => sectorCount(group?.laps ?? []), [group]);
  const { base, target } = pair;
  const trackId = group?.trackId;
  const pick = useCallback((lap: LapMeta) => { if (trackId) onPairChange(pickLap({ base, target }, lap), trackId); }, [onPairChange, base, target, trackId]);

  if (!group) {
    return (
      <div data-testid="compare-start" className={PAGE}>
        <Header />
        <div className="grid flex-1 content-center justify-items-center gap-4 rounded-app-card bg-app-card p-8 text-center text-app-subtext text-app-text-secondary">
          {failed
            ? <p role="alert">{m.common_error()} <button type="button" className="cursor-pointer underline" onClick={onRetry}>{m.label_retry()}</button></p>
            : loading ? <p role="status">{m.common_loading()}</p> : <><p>{m.compare_start_no_laps()}</p><ImportLink gameId={gameId} /></>}
        </div>
      </div>
    );
  }

  const changeTrack = (nextTrackId: string) => {
    if (nextTrackId === trackId) return;
    setFilters((current) => ({ ...current, carId: null, tuneName: null }));
    onTrackChange(nextTrackId);
  };
  const filterNote = isFiltered(filters) && <>
    <button type="button" onClick={() => setFilters(NO_FILTERS)} className={`cursor-pointer text-app-detail whitespace-nowrap underline underline-offset-3 ${FOCUS}`}>{m.sessions_clear_filters()}</button>
    <span role="status" className="text-app-detail whitespace-nowrap text-app-text-secondary">{m.compare_start_shown({ shown: shown.length, total: owned.length })}</span>
  </>;
  const empty = (
    <div className="grid flex-1 content-center justify-items-center gap-4 p-8 text-center text-app-subtext text-app-text-secondary">
      <p>{owner === "others" && owned.length === 0 ? m.compare_start_no_others() : m.compare_start_no_match()}</p>
      {owner === "others" && owned.length === 0 && <ImportLink gameId={gameId} />}
    </div>
  );
  return (
    <div data-testid="compare-start" className={PAGE}>
      <Header>
        <StartFilters laps={owned} carNames={carNames} owner={owner} onOwnerChange={setOwner} filters={filters} onFiltersChange={setFilters} onOpponents={onOpponents} />
      </Header>
      <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-[14px] @5xl/workspace:content-stretch @5xl/workspace:grid-cols-[250px_minmax(0,13fr)_minmax(300px,11fr)] @5xl/workspace:grid-rows-[minmax(0,1fr)]">
        <StartTracks gameId={gameId} tracks={listed} selectedId={group.trackId} onSelect={changeTrack} />
        <StartLapList key={group.trackId} laps={shown} carNames={carNames} pair={pair} bestTime={bestTime} sectors={sectors} sort={sort} onSortChange={setSort} filterNote={filterNote} empty={empty} onPick={pick} />
        <StartPair pair={pair} carNames={carNames} sectors={sectors} onCompare={onCompare}
          map={<PairTrackMap gameId={gameId} trackId={group.trackId} track={infoById.get(group.trackId)} pair={pair} />} />
      </div>
    </div>
  );
}
