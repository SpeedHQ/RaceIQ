import { getGame } from "@raceiq/shared/games/registry";
import type { GameId } from "@raceiq/shared/games/ids";
import { useCarsForGame, useTracksForGame } from "@raceiq/client-platform/hooks/catalog-queries";
import { useSessions } from "@raceiq/client-platform/hooks/session-queries";

/** Appends the id when another option shares the same display name. */
function disambiguatedLabel(names: readonly string[], nameOf: (id: string) => string) {
  return (id: string) => {
    const name = nameOf(id);
    if (name === id) return id;
    return names.filter((candidate) => candidate === name).length > 1 ? `${name} (${id})` : name;
  };
}

export function useCatalogLabels(gameId: GameId) {
  const sessions = useSessions({ gameId });
  const trackCatalog = useTracksForGame(gameId);
  const carCatalog = useCarsForGame(gameId);
  const ownSessions = (sessions.data ?? []).filter((session) => session.ownership === "mine")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  const tracks = [...new Set([...(trackCatalog.data ?? []).map(({ id }) => id), ...ownSessions.map((session) => session.trackId)])];
  const cars = [...new Set([...(carCatalog.data ?? []).map(({ id }) => id), ...ownSessions.map((session) => session.carId)])];
  const game = getGame(gameId);
  const trackName = (id: string) => {
    const track = trackCatalog.data?.find((candidate) => candidate.id === id);
    return track ? `${track.name}${track.variant ? ` · ${track.variant}` : ""}` : game.getTrackName(id);
  };
  const carName = (id: string) => carCatalog.data?.find((car) => car.id === id)?.name ?? game.getCarName(id);
  return {
    sessions, trackCatalog, carCatalog, latest: ownSessions[0], tracks, cars,
    trackLabel: disambiguatedLabel(tracks.map(trackName), trackName),
    carLabel: disambiguatedLabel(cars.map(carName), carName),
  };
}
