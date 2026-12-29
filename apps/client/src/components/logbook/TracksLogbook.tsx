import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LogbookVisit } from "@raceiq/shared/racing/laps/logbook";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { countryName } from "@raceiq/client-platform/format/country-names";
import { getGame } from "@raceiq/shared/games/registry";
import { GamePackNotice } from "@raceiq/tracks-catalogue/ui";
import { trackRoutePath } from "@raceiq/client-platform/routes/track-routes";
import { m } from "@raceiq/client-platform/messages";
import type { LogbookCar } from "./cars";
import { bestLap, bestVisit, drivenIds, groupVenues, groupVisits, matchesSearch, similarVenues, undrivenVenues, type LogbookGroup, type Venue } from "./derive";
import { cornerText, formatAgo, formatCount, formatTrackLength, lapCount, midSentence } from "./format";
import { PaceChart } from "./PaceChart";
import { ActionLink, ActionRow, BigFigure, CarPhoto, DetailList, DetailTitle, EmptyLine, FILM_PICTURE, Filmstrip, GainText, LapTimeCell, LogbookPage, PageStatus, PiTag, TitleBar } from "./parts";
import { PRESSABLE, SECTION_HEADING, SMALL_DIM, TWO_COLUMNS } from "./styles";
import { CornerMap, hasTrackMap, TrackThumb } from "./TrackMaps";
import { useLogbook, type NamedTrack } from "./use-logbook";

type CarLookup = (id: string) => LogbookCar;

function matchesTrack(query: string, { name, info }: NamedTrack): boolean {
  return matchesSearch(query, name, info?.variant, info?.location, info && countryName(info.country));
}

function TrackFacts({ info }: { info: NamedTrack["info"] }) {
  const units = useUnits();
  const facts = info && [info.variant, formatTrackLength(info.lengthKm, units), midSentence(cornerText(info.cornerCount))].filter(Boolean).join(", ");
  return facts ? <p className="text-app-text-muted">{facts}</p> : null;
}

function BestLapGain({ gain }: { gain: number | null }) {
  return (
    <p>
      {gain === null ? <span className="text-app-text-muted">{m.logbook_first_visit_in_car()}</span> : <><GainText gain={gain} /> {m.logbook_than_before()}</>}
    </p>
  );
}

function TrackActions({ gameId, track, replayPath }: { gameId: GameId; track: NamedTrack; replayPath: string | null }) {
  return (
    <ActionRow>
      {replayPath && <ActionLink main to={replayPath}>{m.logbook_review_best_lap()}</ActionLink>}
      {track.info && <ActionLink to={trackRoutePath(gameId, track.id)}>{m.logbook_open_track()}</ActionLink>}
    </ActionRow>
  );
}

function TrackResume({ gameId, track, group, carOf }: { gameId: GameId; track: NamedTrack; group: LogbookGroup; carOf: CarLookup }) {
  const car = carOf(group.visits[0].carId);
  const visits = group.visits.filter((visit) => visit.carId === car.id);
  const best = bestVisit(visits, track.id, car.id);
  const { info } = track;
  const showsMap = hasTrackMap(info);
  const replayPath = best && `/${getGame(gameId).routePrefix}/sessions/${best.visit.sessionId}/replay/${best.lap.id}`;
  return (
    <section data-testid="logbook-detail" className={`mb-[26px] items-start border-b border-app-border pt-2 pb-7 ${showsMap ? TWO_COLUMNS : ""}`}>
      {showsMap && <div><CornerMap gameId={gameId} track={info} /></div>}
      <div className="min-w-0">
        <DetailTitle>{track.name}</DetailTitle>
        <TrackFacts info={info} />
        <BigFigure>{best ? formatLapTime(best.lap.time) : m.logbook_no_valid_lap()}</BigFigure>
        {best && <BestLapGain gain={best.gain} />}
        <div className="mt-[14px]">
          <PaceChart visits={visits} />
          <span className={SMALL_DIM}>{best ? m.logbook_pace_caption({ car: car.name }) : m.logbook_pace_caption_no_best({ car: car.name })}</span>
        </div>
        <TrackActions gameId={gameId} track={track} replayPath={replayPath} />
      </div>
    </section>
  );
}

function TrackHistory({ group, carOf }: { group: LogbookGroup; carOf: CarLookup }) {
  const cars = drivenIds(group.visits, "carId")
    .map((id) => ({ car: carOf(id), best: bestVisit(group.visits, group.id, id) }))
    .sort((a, b) => (a.best?.lap.time ?? Number.MAX_VALUE) - (b.best?.lap.time ?? Number.MAX_VALUE));
  const hasPhotos = cars.some(({ car }) => car.imageUrl);
  return (
    <div className={`mb-9 ${TWO_COLUMNS}`}>
      <DetailList
        title={m.logbook_your_visits()}
        columns="110px minmax(0,1fr) 60px 80px"
        rows={group.visits.map((visit) => {
          const best = bestLap(visit.laps);
          return {
            key: visit.sessionId,
            cells: (
              <>
                <span className="text-app-text-muted">{formatAgo(visit.createdAt)}</span>
                <span>{carOf(visit.carId).name}</span>
                <span className="text-right text-app-text-muted">{lapCount(visit.laps.length)}</span>
                <LapTimeCell>{best && formatLapTime(best.time)}</LapTimeCell>
              </>
            ),
          };
        })}
      />
      <DetailList
        title={m.logbook_cars_used_here()}
        columns={hasPhotos ? "72px minmax(0,1fr) 80px" : "minmax(0,1fr) 80px"}
        rows={cars.map(({ car, best }) => ({
          key: car.id,
          cells: (
            <>
              {hasPhotos && <span><CarPhoto car={car} className="h-[42px] w-[72px]" /></span>}
              <span>{car.name}{car.pi !== undefined && <><br /><PiTag pi={car.pi} /></>}</span>
              <LapTimeCell>{best && formatLapTime(best.lap.time)}</LapTimeCell>
            </>
          ),
        }))}
      />
    </div>
  );
}

function SimilarTracks({ gameId, name, venues }: { gameId: GameId; name: string; venues: Venue<TrackInfo>[] }) {
  const units = useUnits();
  return (
    <section data-testid="logbook-similar">
      <h2 className={SECTION_HEADING}>{m.logbook_if_you_like({ track: name })}</h2>
      <p className="text-app-text-muted">{m.logbook_if_you_like_hint()}</p>
      <div className="mt-3 mb-[34px] grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-[14px]">
        {venues.map(({ name: venueName, main }) => (
          <Link key={main.id} to={trackRoutePath(gameId, main.id) as never} className={`grid grid-cols-[70px_minmax(0,1fr)] items-center gap-3 rounded-[8px] bg-app-surface p-[14px] ${PRESSABLE}`}>
            <span><TrackThumb gameId={gameId} track={main} width={70} height={54} strokeWidth={1.8} /></span>
            <span>
              <b className="font-medium">{venueName}</b>
              <span className={`block ${SMALL_DIM}`}>{[formatTrackLength(main.lengthKm, units), cornerText(main.cornerCount)].filter(Boolean).join(", ")}</span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function NewVenues({ gameId, venues }: { gameId: GameId; venues: Venue<TrackInfo>[] }) {
  const units = useUnits();
  const byCountry = new Map<string, Venue<TrackInfo>[]>();
  for (const venue of venues) {
    const country = countryName(venue.country);
    const listed = byCountry.get(country);
    if (listed) listed.push(venue);
    else byCountry.set(country, [venue]);
  }
  return (
    <section data-testid="logbook-new-venues">
      <h2 className={SECTION_HEADING}>{m.logbook_new_to_you()}</h2>
      <p className="text-app-text-muted">{formatCount(venues.length, m.logbook_venues_not_driven_one, m.logbook_venues_not_driven)}</p>
      <div className="mt-[14px] grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-x-7 gap-y-[26px]">
        {[...byCountry].sort(([a], [b]) => a.localeCompare(b)).map(([country, listed]) => {
          const rows = listed.map(({ name, main }) => (
            <Link key={main.id} to={trackRoutePath(gameId, main.id) as never} data-testid={`logbook-venue-${main.id}`} className={`grid w-full grid-cols-[36px_minmax(0,1fr)_auto] items-center gap-[10px] rounded-[4px] px-1 py-[6px] hover:bg-(--logbook-row-hover) ${PRESSABLE}`}>
              <span><TrackThumb gameId={gameId} track={main} width={36} height={28} strokeWidth={1.3} padding={2} /></span>
              <span>{name}</span>
              <span className={SMALL_DIM}>{formatTrackLength(main.lengthKm, units)}</span>
            </Link>
          ));
          // Some games publish no country: their venues fill the grid as one unnamed list.
          if (!country) return rows;
          return (
            <section key={country}>
              <h3 className="border-b border-app-border pb-[6px] text-app-detail font-semibold">{country}</h3>
              {rows}
            </section>
          );
        })}
      </div>
    </section>
  );
}

function TracksContent({ gameId, visits, tracks, trackOf, carOf, query }: { gameId: GameId; visits: LogbookVisit[]; tracks: TrackInfo[]; trackOf: (id: string) => NamedTrack; carOf: CarLookup; query: string }) {
  const [selectedId, setSelectedId] = useState<string>();
  const newVenues = useMemo(() => undrivenVenues(groupVenues(tracks.filter((track) => track.category !== "free-roam")), visits), [tracks, visits]);
  const groups = useMemo(() => {
    const freeRoam = new Set(tracks.filter((track) => track.category === "free-roam").map((track) => track.id));
    return groupVisits(visits.filter((visit) => !freeRoam.has(visit.trackId)), "trackId");
  }, [tracks, visits]);
  const shown = groups.filter((group) => matchesTrack(query, trackOf(group.id)));
  const group = shown.find(({ id }) => id === selectedId) ?? shown[0];
  const track = group && trackOf(group.id);
  const similar = track?.info ? similarVenues(track.info, newVenues) : [];
  const foundVenues = newVenues.filter((venue) => matchesSearch(query, venue.name, venue.location, countryName(venue.country), ...venue.layouts.map((layout) => layout.variant)));

  return (
    <>
      {group && track ? (
        <>
          <Filmstrip
            label={m.logbook_tracks_strip_label()}
            selectedId={group.id}
            onSelect={setSelectedId}
            items={shown.map(({ id, visits: [latest] }) => {
              const { name, info } = trackOf(id);
              return {
                id,
                name,
                when: formatAgo(latest.createdAt),
                picture: hasTrackMap(info) && <TrackThumb gameId={gameId} track={info} width={134} height={62} strokeWidth={1.8} className={FILM_PICTURE} />,
              };
            })}
          />
          <TrackResume key={group.id} gameId={gameId} track={track} group={group} carOf={carOf} />
          <TrackHistory group={group} carOf={carOf} />
          {similar.length > 0 && <SimilarTracks gameId={gameId} name={track.name} venues={similar} />}
        </>
      ) : (
        <EmptyLine>{groups.length === 0 ? m.logbook_no_driving() : m.logbook_no_match()}</EmptyLine>
      )}
      <NewVenues gameId={gameId} venues={foundVenues} />
    </>
  );
}

export function TracksLogbook({ gameId }: { gameId: GameId }) {
  const [query, setQuery] = useState("");
  const { visits, tracks, trackOf, carOf, isPending, isError, retry } = useLogbook(gameId);
  return (
    <LogbookPage>
      <TitleBar title={m.logbook_tracks_title()} placeholder={m.logbook_search_tracks()} query={query} onQuery={setQuery} />
      <GamePackNotice gameId={gameId} className="mb-4" />
      {isError || isPending ? (
        <PageStatus isError={isError} loading={m.trackviewer_loading()} retry={retry} />
      ) : (
        <TracksContent gameId={gameId} visits={visits} tracks={tracks} trackOf={trackOf} carOf={carOf} query={query} />
      )}
    </LogbookPage>
  );
}
