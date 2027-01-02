import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LogbookVisit } from "@raceiq/shared/racing/laps/logbook";
import { getCarModel, loadCarModelConfigs } from "@raceiq/client-platform/models/car-models";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { getGame } from "@raceiq/shared/games/registry";
import { GamePackNotice } from "@raceiq/tracks-catalogue/ui";
import { supportsGameFeature } from "@raceiq/client-platform/routes/game-routes";
import { m } from "@raceiq/client-platform/messages";
import { CarShelves } from "./CarShelves";
import type { LogbookCar } from "./cars";
import { bestVisit, distanceKm, drivenIds, groupVisits, matchesSearch, type LogbookGroup } from "./derive";
import { formatAgo, formatDrivenDistance, lapCount, midSentence, visitCount } from "./format";
import { ActionLink, ActionRow, BigFigure, CarPhoto, DetailCard, DetailList, EmptyLine, GainText, LapTimeCell, LogbookColumns, LogbookPage, LogbookPicker, PageStatus, PICKER_PICTURE, PiTag, TitleBar } from "./parts";
import { SMALL_DIM } from "./styles";
import { hasTrackMap, TrackThumb } from "./TrackMaps";
import { useLogbook, type NamedTrack } from "./use-logbook";

/** Most games' photos carry their own backdrop, which would show as a box on the card. */
const FADED_EDGES = "[mask-image:linear-gradient(to_right,transparent,black_12%,black_88%,transparent),linear-gradient(to_bottom,transparent,black_14%,black_80%,transparent)] [mask-composite:intersect]";

type TrackLookup = (id: string) => NamedTrack;

function useHasCarModel(gameId: GameId, carId: string): boolean {
  const enabled = gameId === "fm-2023";
  const { isSuccess } = useQuery({
    queryKey: ["logbook-car-models"],
    queryFn: async () => {
      await loadCarModelConfigs();
      return true;
    },
    enabled,
    staleTime: Infinity,
  });
  return enabled && isSuccess && getCarModel(carId).hasModel;
}

function CarFacts({ car }: { car: LogbookCar }) {
  const { unit } = useUnits();
  const weight = unit === "metric" ? car.weightKg && `${Math.round(car.weightKg).toLocaleString()} kg` : car.weightLb && `${Math.round(car.weightLb).toLocaleString()} lb`;
  const facts = [
    { label: m.label_power(), value: car.powerHp && `${car.powerHp.toLocaleString()} hp` },
    { label: m.label_weight(), value: weight },
    { label: m.label_drivetrain(), value: car.drivetrain },
  ].filter(({ value }) => value);
  if (facts.length === 0) return null;
  return (
    <dl className="mt-[14px] grid content-start">
      {facts.map(({ label, value }) => (
        <div key={label} className="flex justify-between gap-3 border-b border-app-border py-[9px]">
          <dt className="text-app-text-muted">{label}</dt>
          <dd className="text-right font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function CarActions({ gameId, carId }: { gameId: GameId; carId: string }) {
  const hasModel = useHasCarModel(gameId, carId);
  const prefix = getGame(gameId).routePrefix;
  const hasSetups = supportsGameFeature(prefix, "setups");
  if (!hasSetups && !hasModel) return null;
  return (
    <ActionRow>
      {hasSetups && <ActionLink main to={`/${prefix}/setups`}>{m.logbook_view_setups()}</ActionLink>}
      {hasModel && <ActionLink to={`/${prefix}/cars/${carId}`}>{m.cars_view_3d_model()}</ActionLink>}
    </ActionRow>
  );
}

function CarResume({ gameId, car, group, trackOf }: { gameId: GameId; car: LogbookCar; group: LogbookGroup; trackOf: TrackLookup }) {
  const units = useUnits();
  const km = distanceKm(group.visits, (id) => trackOf(id).info?.lengthKm);
  const visits = visitCount(group.visits.length);
  const when = midSentence(formatAgo(group.visits[0].createdAt));
  return (
    <DetailCard
      title={car.title}
      facts={<>
        {car.division && <p className="text-app-text-muted">{car.division}</p>}
        {car.pi !== undefined && <p className="mt-[10px]"><PiTag pi={car.pi} /></p>}
      </>}
      picture={car.imageUrl && <CarPhoto car={car} className={`absolute inset-0 m-auto max-h-full w-full ${car.studioImage ? "" : FADED_EDGES}`} />}
    >
      <BigFigure>{lapCount(group.lapCount)}</BigFigure>
      <p className="text-app-text-muted">
        {km === null ? m.logbook_visits_last_driven({ visits, when }) : m.logbook_distance_over_visits({ distance: formatDrivenDistance(km, units), visits, when })}
      </p>
      <CarFacts car={car} />
      <div className="mt-[18px] empty:hidden"><CarActions gameId={gameId} carId={car.id} /></div>
    </DetailCard>
  );
}

function CarHistory({ gameId, group, trackOf }: { gameId: GameId; group: LogbookGroup; trackOf: TrackLookup }) {
  const tracks = drivenIds(group.visits, "trackId").map((id) => ({ track: trackOf(id), best: bestVisit(group.visits, id, group.id) }));
  const hasMaps = tracks.some(({ track }) => hasTrackMap(track.info));
  return (
    <>
      <DetailList
        title={m.logbook_best_laps_in_car()}
        columns={hasMaps ? "64px minmax(0,1fr) auto auto" : "minmax(0,1fr) auto auto"}
        rows={tracks.map(({ track, best }) => ({
          key: track.id,
          cells: (
            <>
              {hasMaps && <span>{track.info && <TrackThumb gameId={gameId} track={track.info} width={60} height={40} strokeWidth={1.7} />}</span>}
              <span>{track.name}{track.info?.variant && <span className={`block ${SMALL_DIM}`}>{track.info.variant}</span>}</span>
              <span className="text-right text-app-label">
                {best && (best.gain === null ? <span className="text-app-text-muted">{m.logbook_first_visit()}</span> : <GainText gain={best.gain} />)}
              </span>
              <LapTimeCell>{best && formatLapTime(best.lap.time)}</LapTimeCell>
            </>
          ),
        }))}
      />
      <DetailList
        title={m.logbook_your_visits()}
        columns="auto minmax(0,1fr) auto"
        rows={group.visits.map((visit) => ({
          key: visit.sessionId,
          cells: (
            <>
              <span className="text-app-text-muted">{formatAgo(visit.createdAt)}</span>
              <span>{trackOf(visit.trackId).name}</span>
              <span className="text-right text-app-text-muted">{lapCount(visit.laps.length)}</span>
            </>
          ),
        }))}
      />
    </>
  );
}

function CarsContent({ gameId, visits, cars, trackOf, carOf, query }: { gameId: GameId; visits: LogbookVisit[]; cars: LogbookCar[]; trackOf: TrackLookup; carOf: (id: string) => LogbookCar; query: string }) {
  const [selectedId, setSelectedId] = useState<string>();
  const groups = useMemo(() => groupVisits(visits, "carId"), [visits]);
  const matchesCar = (car: LogbookCar) => matchesSearch(query, car.title, car.group, car.division, car.searchTerms);
  const shown = groups.filter((group) => matchesCar(carOf(group.id)));
  const group = shown.find(({ id }) => id === selectedId) ?? shown[0];

  const shelves = <CarShelves gameId={gameId} cars={cars.filter(matchesCar)} />;

  if (!group) return <><EmptyLine>{groups.length === 0 ? m.logbook_no_driving() : m.logbook_no_match()}</EmptyLine>{shelves}</>;
  return (
    <LogbookColumns
      picker={
        <LogbookPicker
          label={m.logbook_cars_strip_label()}
          selectedId={group.id}
          onSelect={setSelectedId}
          items={shown.map(({ id, drivenSeconds }) => {
            const car = carOf(id);
            return { id, name: car.name, drivenSeconds, picture: <CarPhoto car={car} className={PICKER_PICTURE} /> };
          })}
        />
      }
      detail={<CarResume key={group.id} gameId={gameId} car={carOf(group.id)} group={group} trackOf={trackOf} />}
    >
      <CarHistory gameId={gameId} group={group} trackOf={trackOf} />
      {shelves}
    </LogbookColumns>
  );
}

export function CarsLogbook({ gameId }: { gameId: GameId }) {
  const [query, setQuery] = useState("");
  const { visits, cars, trackOf, carOf, isPending, isError, retry } = useLogbook(gameId);
  return (
    <LogbookPage>
      <TitleBar title={m.logbook_cars_title()} placeholder={m.logbook_search_cars()} query={query} onQuery={setQuery} />
      <GamePackNotice gameId={gameId} className="mb-4" />
      {isError || isPending ? (
        <PageStatus isError={isError} loading={m.cars_loading()} retry={retry} />
      ) : (
        <CarsContent gameId={gameId} visits={visits} cars={cars} trackOf={trackOf} carOf={carOf} query={query} />
      )}
    </LogbookPage>
  );
}
