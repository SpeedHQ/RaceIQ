import { useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { useResolveNames } from "@raceiq/client-platform/hooks/catalog-queries";
import { useLaps } from "@raceiq/client-platform/hooks/laps";
import { m } from "@raceiq/client-platform/messages";
import { compareTrackSearch } from "@raceiq/client-platform/routes/game-routes";
import { getGame } from "@raceiq/shared/games/registry";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { buildAnalyseLapOption, lapSessionLabel } from "./lap-options";

const canCompare = (lap: LapMeta) => lap.lapTime > 0 && lap.carId != null && lap.trackId != null && lap.telemetryAvailable !== false && lap.processing?.state === "ready";

/** Sessions with the laps Compare can open beside `lap`: its own first, then the same car, newest first. */
function comparableSessions(laps: LapMeta[], lap: LapMeta): LapMeta[][] {
  const sessions = new Map<number, LapMeta[]>();
  for (const other of laps) {
    if (other.id === lap.id || other.trackId !== lap.trackId || !canCompare(other)) continue;
    const session = sessions.get(other.sessionId);
    if (session) session.push(other);
    else sessions.set(other.sessionId, [other]);
  }
  const rank = (session: LapMeta[]) => session[0]!.sessionId === lap.sessionId ? 0 : session[0]!.carId === lap.carId ? 1 : 2;
  return [...sessions.values()].sort((a, b) => rank(a) - rank(b) || b[0]!.sessionId - a[0]!.sessionId);
}

/** Opens Compare with `lap` and the second lap the driver picks. */
export function CompareLapPicker({ gameId, lap, className }: { gameId: GameId; lap: LapMeta; className: string }) {
  const navigate = useNavigate();
  const isComparable = canCompare(lap);
  const { data: laps } = useLaps({ enabled: isComparable });
  const sessions = useMemo(() => isComparable && laps ? comparableSessions(laps, lap) : [], [isComparable, laps, lap]);
  const otherCars = useMemo(() => [...new Set(sessions.map(([first]) => first!.carId!))].filter((carId) => carId !== lap.carId), [sessions, lap.carId]);
  const { data: names } = useResolveNames([], otherCars);
  const options = useMemo(() => sessions.flatMap((session) => {
    const carId = session[0]!.carId!;
    const label = lapSessionLabel(session);
    const group = carId === lap.carId ? label : `${names?.carNames[carId] ?? carId} · ${label}`;
    return session.map((other) => ({ ...buildAnalyseLapOption(other), group }));
  }), [sessions, names, lap.carId]);

  function openCompare(value: string) {
    const other = laps?.find((candidate) => candidate.id === Number(value));
    if (!other) return;
    void navigate({
      to: "/$gameid/compare",
      params: { gameid: getGame(gameId).routePrefix },
      search: { ...compareTrackSearch(lap.trackId!), carA: lap.carId ?? undefined, carB: other.carId, lapA: lap.id, lapB: other.id },
    });
  }

  return <SearchSelect value="" onChange={openCompare} options={options} placeholder={m.label_compare()} ariaLabel={m.sessions_compare_pick()} disabled={options.length === 0} className={className} />;
}
