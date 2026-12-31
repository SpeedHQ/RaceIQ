import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState, type ReactNode } from "react";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useCarImageSource } from "@raceiq/client-platform/hooks/game-packs";
import { m } from "@raceiq/client-platform/messages";
import { getGameRoute } from "@raceiq/client-platform/stores/game";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Button } from "@raceiq/client-ui/button";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { Tabs, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { LEADERBOARD_PLACES, rankLaps, type LapAid, type LeaderboardLap, type LeaderboardTrack, type RankedLap } from "@raceiq/online/contracts/leaderboard";
import { useRaceIqOnline } from "@raceiq/online/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import { fetchLeaderboardLaps, fetchLeaderboardTracks, fetchTrackLaps } from "../rpc";
import { leaderboardTitle, noOwnLapText, ownPlaceText, seconds } from "./headline";

const AID_LABELS: Record<LapAid, () => string> = {
  tc: m.leaderboard_aid_tc, abs: m.leaderboard_aid_abs, steering: m.leaderboard_aid_steering, braking: m.leaderboard_aid_braking,
  gearbox: m.leaderboard_aid_gearbox, pit: m.leaderboard_aid_pit, pitRelease: m.leaderboard_aid_pit_release, racingLine: m.leaderboard_aid_racing_line,
  ersAssist: m.leaderboard_aid_ers_assist, drsAssist: m.leaderboard_aid_drs_assist, ers: m.leaderboard_aid_ers, drs: m.leaderboard_aid_drs,
};
const ALL = "all";
const SHORT_LIST = 5;
const REFRESH_MS = 2 * 60_000;
const CLASS_ORDER = ["GT3", "GT2", "GT4", "Cup", "Formula", "Track", "Road", "Unknown"];
const PICKER = "w-full rounded-full border-0 bg-app-card px-1.5 dark:bg-app-card @3xl/workspace:w-52";
const HEADLINE = "text-xl font-semibold tracking-tight text-app-text text-balance @3xl/workspace:text-3xl";

/** The shared laps of one track. Without `trackId` it also picks the track and layout. */
export function Leaderboard({ gameId, trackId }: { gameId: GameId; trackId?: string }) {
  return trackId ? <TrackBoard gameId={gameId} trackId={trackId} /> : <BoardWithTrackPicker gameId={gameId} />;
}

function BoardWithTrackPicker({ gameId }: { gameId: GameId }) {
  const [picked, setPicked] = useState<string>();
  const query = useQuery({ queryKey: ["leaderboard-tracks", gameId], queryFn: () => fetchLeaderboardTracks(gameId), staleTime: REFRESH_MS });
  const tracks = useMemo(() => query.data?.toSorted((a, b) => b.drivers - a.drivers), [query.data]);
  if (query.isError) return <Unavailable onRetry={() => void query.refetch()} />;
  if (!tracks) return <Loading />;
  const track = tracks.find((entry) => entry.trackId === picked) ?? tracks[0];
  if (!track) return <Empty />;
  return <TrackBoard key={track.trackId} gameId={gameId} trackId={track.trackId} trackName={track.name} pickers={<TrackPickers tracks={tracks} track={track} onPick={setPicked} />} />;
}

function TrackPickers({ tracks, track, onPick }: { tracks: LeaderboardTrack[]; track: LeaderboardTrack; onPick: (trackId: string) => void }) {
  const names = [...new Set(tracks.map((entry) => entry.name))].toSorted((a, b) => a.localeCompare(b));
  const layouts = tracks.filter((entry) => entry.name === track.name);
  return (
    <>
      <SearchSelect className={PICKER} ariaLabel={m.label_track()} value={track.name} options={names.map((name) => ({ value: name, label: name }))} onChange={(name) => onPick(tracks.find((entry) => entry.name === name)!.trackId)} />
      <SearchSelect className={PICKER} ariaLabel={m.track_layout_label()} value={track.trackId} options={layouts.map((entry) => ({ value: entry.trackId, label: entry.layout }))} onChange={onPick} />
    </>
  );
}

function TrackBoard({ gameId, trackId, trackName, pickers }: { gameId: GameId; trackId: string; trackName?: string; pickers?: ReactNode }) {
  const query = useQuery({ queryKey: ["leaderboard-laps", gameId, trackId], queryFn: () => fetchLeaderboardLaps(gameId, trackId), staleTime: REFRESH_MS });
  const laps = query.data;
  if (!laps?.length) {
    return (
      <>
        {pickers && <div className="flex flex-col gap-2 @3xl/workspace:flex-row @3xl/workspace:justify-end">{pickers}</div>}
        {query.isError ? <Unavailable onRetry={() => void query.refetch()} /> : laps ? <Empty /> : <Loading />}
      </>
    );
  }
  return <Board gameId={gameId} trackId={trackId} trackName={trackName} pickers={pickers} laps={laps} />;
}

function classRank(name: string): number {
  const index = CLASS_ORDER.indexOf(name);
  return index < 0 ? CLASS_ORDER.length : index;
}

function Board({ gameId, trackId, trackName, pickers, laps }: { gameId: GameId; trackId: string; trackName: string | undefined; pickers: ReactNode; laps: LeaderboardLap[] }) {
  const [pickedClass, setCarClass] = useState(ALL);
  const [pickedCar, setCarId] = useState(ALL);
  const connection = useRaceIqOnline().state?.connection;
  const userId = connection?.status === "connected" ? connection.account.userId : undefined;

  const cars = useMemo(() => [...new Map(laps.map((lap) => [lap.car.id, lap.car])).values()], [laps]);
  const classes = useMemo(() => [...new Set(cars.map((car) => car.class))].toSorted((a, b) => classRank(a) - classRank(b)), [cars]);
  // A refresh can take away the last lap of the picked class or car.
  const carClass = cars.some((car) => car.class === pickedClass) ? pickedClass : ALL;
  const carId = cars.some((car) => car.id === pickedCar) ? pickedCar : ALL;
  const carOptions = useMemo(() => [
    { value: ALL, label: m.track_detail_all_cars() },
    ...cars.filter((car) => carClass === ALL || car.class === carClass).map((car) => ({ value: car.id, label: car.name })).toSorted((a, b) => a.label.localeCompare(b.label)),
  ], [cars, carClass]);
  const ranked = useMemo(() => rankLaps(laps, { carClass: carClass === ALL ? undefined : carClass, carId: carId === ALL ? undefined : carId }), [laps, carClass, carId]);

  const own = userId ? ranked.find((lap) => lap.driver.userId === userId) : undefined;
  const hero = own ?? ranked[0]!;
  const filter = carId !== ALL ? hero.car.name : carClass !== ALL ? carClass : undefined;
  return (
    <div data-testid="leaderboard">
      <div className="flex flex-col gap-3 @3xl/workspace:flex-row @3xl/workspace:flex-wrap @3xl/workspace:items-center @3xl/workspace:justify-between">
        {classes.length > 1 && (
          <Tabs value={carClass} onValueChange={(value: string) => { setCarClass(value); setCarId(ALL); }} className="w-fit max-w-full overflow-x-auto rounded-full bg-app-card p-1">
            <TabsList variant="pills" aria-label={m.track_detail_class()} className="bg-transparent p-0">
              {[ALL, ...classes].map((name) => (
                <TabsTrigger key={name} value={name} variant="pills" className="px-4 data-[active]:rounded-full data-[active]:bg-app-selected">
                  {name === ALL ? m.trackdetail_all_classes() : name === "Unknown" ? m.leaderboard_other_cars() : name}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )}
        <div className="flex flex-col gap-2 @3xl/workspace:ml-auto @3xl/workspace:flex-row">
          {pickers}
          <SearchSelect className={PICKER} ariaLabel={m.label_car()} value={carId} options={carOptions} onChange={setCarId} />
        </div>
      </div>

      <section className="mt-6 grid items-center gap-6 @3xl/workspace:grid-cols-[1fr_330px] @3xl/workspace:gap-8">
        <div className="min-w-0">
          <h2 className="mb-4 text-app-heading font-semibold text-app-text">{leaderboardTitle(!!own, filter, trackName)}</h2>
          <div className="text-app-text"><DotNumber value={formatLapTime(hero.lapTimeMs / 1000)} className="text-5xl @3xl/workspace:text-7xl" /></div>
          <p className={`mt-5 ${HEADLINE}`}>{own ? ownPlaceText(ranked, own, filter) : noOwnLapText(hero, filter, !!userId)}</p>
          {own && <AnalyseOwnLap gameId={gameId} trackId={trackId} lap={own} />}
        </div>
        <HeroCar gameId={gameId} car={hero.car} />
      </section>

      <LapLists key={`${carClass}:${carId}`} gameId={gameId} laps={ranked} own={own} />
    </div>
  );
}

function LapLists({ gameId, laps, own }: { gameId: GameId; laps: RankedLap[]; own: RankedLap | undefined }) {
  const [expanded, setExpanded] = useState(false);
  const isBehindList = own !== undefined && own.rank > SHORT_LIST;
  const start = isBehindList ? Math.max(0, Math.min(own.rank - 3, laps.length - SHORT_LIST)) : 0;
  const top = laps.slice(0, LEADERBOARD_PLACES);
  const shown = expanded ? top : laps.slice(0, isBehindList ? SHORT_LIST : SHORT_LIST * 2);
  const list = (rows: RankedLap[]) => <ol>{rows.map((lap) => <LapRow key={lap.lapId} gameId={gameId} lap={lap} fastestMs={laps[0]!.lapTimeMs} isOwn={lap === own} />)}</ol>;
  return (
    <div className={`mt-7 grid items-start gap-3.5 ${isBehindList ? "@4xl/workspace:grid-cols-2" : ""}`}>
      {isBehindList && <ListCard title={m.leaderboard_around()}>{list(laps.slice(start, start + SHORT_LIST))}</ListCard>}
      <ListCard title={m.compare_start_fastest()}>
        {list(shown)}
        {shown.length < top.length && <Button variant="app-ghost" size="app-lg" className="mt-1 w-full" onClick={() => setExpanded(true)}>{m.leaderboard_show_all({ count: top.length })}</Button>}
      </ListCard>
    </div>
  );
}

function ListCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-app-card bg-app-card p-3">
      <h3 className="px-3 pt-2 pb-1 text-app-subtext font-semibold text-app-text">{title}</h3>
      {children}
    </section>
  );
}

function LapRow({ gameId, lap, fastestMs, isOwn }: { gameId: GameId; lap: RankedLap; fastestMs: number; isOwn: boolean }) {
  return (
    <li aria-current={isOwn || undefined} className={`flex min-h-15 items-center gap-3 rounded-xl px-2 @3xl/workspace:gap-3.5 @3xl/workspace:px-3 ${isOwn ? "bg-app-selected" : ""}`}>
      <span className="w-7 shrink-0 text-right text-app-subtext tabular-nums text-app-text-secondary">{lap.rank}</span>
      <CarPicture gameId={gameId} imageUrl={lap.car.imageUrl} className="hidden h-10 w-18 shrink-0 rounded-lg @[420px]/workspace:block" />
      <span className="min-w-0 flex-1">
        <b className="block truncate text-app-body font-semibold text-app-text">
          {lap.driver.displayName}
          {isOwn && <span className="ml-2 text-app-detail font-normal text-app-accent">{m.lap_pace_you()}</span>}
        </b>
        <span className="flex gap-2.5 text-app-detail text-app-text-secondary">
          <span className="truncate">{lap.car.name}</span>
          {lap.gameVersion && <span className="shrink-0 tabular-nums">v{lap.gameVersion}</span>}
        </span>
        {lap.aids.length > 0 && (
          <ul aria-label={m.leaderboard_aids()} className="mt-1 flex flex-wrap gap-1 pb-1">
            {lap.aids.map((aid) => <li key={aid} className="rounded-full bg-app-card-raised px-2 text-app-detail text-app-text-secondary">{AID_LABELS[aid]()}</li>)}
          </ul>
        )}
      </span>
      <span className="flex shrink-0 flex-col items-end tabular-nums @3xl/workspace:flex-row-reverse @3xl/workspace:items-center @3xl/workspace:gap-3">
        <span className="text-right text-app-body font-semibold text-app-text @3xl/workspace:w-20">{formatLapTime(lap.lapTimeMs / 1000)}</span>
        {lap.lapTimeMs > fastestMs && <span className="text-right text-app-detail text-app-text-secondary">+{seconds(lap.lapTimeMs - fastestMs)}</span>}
      </span>
    </li>
  );
}

/** Cars without a picture are named in the list only. */
function HeroCar({ gameId, car }: { gameId: GameId; car: LeaderboardLap["car"] }) {
  const { key, src, onError } = useCarImageSource(gameId, car.imageUrl);
  if (!src) return null;
  return (
    <figure>
      <img key={key} src={src} alt="" decoding="async" onError={onError} className="h-44 w-full rounded-app-card object-cover object-[50%_54%] @3xl/workspace:h-52" />
      <figcaption className="mt-2 text-app-detail text-app-text-secondary">{car.name}</figcaption>
    </figure>
  );
}

function CarPicture({ gameId, imageUrl, className }: { gameId: GameId; imageUrl: string | null; className: string }) {
  const { key, src, onError } = useCarImageSource(gameId, imageUrl);
  return src
    ? <img key={key} src={src} alt="" loading="lazy" decoding="async" onError={onError} className={`object-cover object-[50%_54%] ${className}`} />
    : <span aria-hidden="true" className={`bg-app-card-raised ${className}`} />;
}

/** Offered only while the recording of the shared lap is still in this driver's own library. */
function AnalyseOwnLap({ gameId, trackId, lap }: { gameId: GameId; trackId: string; lap: RankedLap }) {
  const navigate = useNavigate();
  const { data } = useQuery({ queryKey: ["track-laps", trackId, gameId], queryFn: () => fetchTrackLaps(trackId, gameId) });
  const local = data?.find((entry) => entry.sessionId != null && entry.carName === lap.car.name && Math.round(entry.lapTime * 1000) === lap.lapTimeMs);
  if (!local) return null;
  return (
    <Button variant="app-outline" size="app-lg" className="mt-5 !rounded-full" onClick={() => void navigate({ to: `${getGameRoute(gameId)}/sessions/${local.sessionId}/replay/${local.lapId}` as never })}>
      {m.leaderboard_analyse()}
    </Button>
  );
}

function Loading() {
  return <div role="status" aria-label={m.leaderboard_loading()} className="mt-7 h-80 animate-pulse rounded-app-card bg-app-card motion-reduce:animate-none" />;
}

function Empty() {
  return <p className={`py-16 ${HEADLINE}`}>{m.leaderboard_empty()}</p>;
}

function Unavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="py-16">
      <p className={HEADLINE}>{m.leaderboard_unavailable()}</p>
      <Button variant="app-outline" size="app-lg" className="mt-5 !rounded-full" onClick={onRetry}>{m.label_retry()}</Button>
    </div>
  );
}
