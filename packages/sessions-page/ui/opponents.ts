import type { OpponentLapCatalog } from "@raceiq/lap-replay-contracts";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";

export const OPPONENT_SECTORS = [1, 2, 3] as const;

export type OpponentLap = OpponentLapCatalog["laps"][number];
type OpponentIdentity = OpponentLapCatalog["sessions"][number];
type LapTiming = { time: number | null; sectors: readonly (number | null)[] };

export type OpponentStanding = LapTiming & { opponent: OpponentIdentity; laps: readonly OpponentLap[] };
type PlayerStanding = LapTiming & { opponent: null };
export type Standing = OpponentStanding | PlayerStanding;

function positive(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

export function opponentLapTiming(lap: OpponentLap): LapTiming {
  return {
    time: lap.lapTime.state === "ok" ? positive(lap.lapTime.value) : null,
    sectors: OPPONENT_SECTORS.map((sector) => {
      const duration = lap.sectors.find((item) => item.semanticId === `timing.sector.last-lap.s${sector}`)?.duration;
      return duration?.state === "ok" ? positive(duration.value) : null;
    }),
  };
}

const UNTIMED: LapTiming = { time: null, sectors: OPPONENT_SECTORS.map(() => null) };

function fastestTiming(laps: readonly OpponentLap[]): LapTiming {
  return laps
    .filter((lap) => lap.validity !== "invalid")
    .map(opponentLapTiming)
    .reduce((best, timing) => timing.time !== null && (best.time === null || timing.time < best.time) ? timing : best, UNTIMED);
}

function playerStanding(session: SessionMeta, laps: readonly LapMeta[]): PlayerStanding | null {
  const time = positive(session.bestLapTime);
  if (time === null) return null;
  const best = laps.find((lap) => lap.isValid && lap.lapTime === time);
  return { opponent: null, time, sectors: OPPONENT_SECTORS.map((sector) => positive(best?.sectorTimes?.[sector - 1])) };
}

export function opponentClasses(catalog: OpponentLapCatalog): string[] {
  return [...new Set(catalog.sessions.flatMap(({ className }) => className ? [className] : []))].sort();
}

/** Fastest first, drivers without a time last. The player's class is unknown, so a class filter leaves the player out. */
export function opponentStandings(catalog: OpponentLapCatalog, session: SessionMeta, laps: readonly LapMeta[], className: string | null): Standing[] {
  const lapsById = new Map(catalog.laps.map((lap) => [lap.opponentLapId, lap]));
  const opponents = catalog.sessions
    .filter((opponent) => className === null || opponent.className === className)
    .map((opponent): Standing => {
      const opponentLaps = opponent.lapIds.flatMap((id) => lapsById.get(id) ?? []);
      return { opponent, laps: opponentLaps, ...fastestTiming(opponentLaps) };
    });
  const player = className === null && opponents.some(({ time }) => time !== null) ? playerStanding(session, laps) : null;
  return (player ? [player, ...opponents] : opponents).sort((a, b) => (a.time ?? Infinity) === (b.time ?? Infinity) ? 0 : (a.time ?? Infinity) - (b.time ?? Infinity));
}

export function fastestSectors(standings: readonly Standing[]): (number | null)[] {
  return OPPONENT_SECTORS.map((_, index) => standings.reduce<number | null>((best, { sectors }) => {
    const value = sectors[index] ?? null;
    return value !== null && (best === null || value < best) ? value : best;
  }, null));
}
