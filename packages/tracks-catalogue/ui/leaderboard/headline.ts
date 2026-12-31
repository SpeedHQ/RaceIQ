import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import type { RankedLap } from "@raceiq/online/contracts/leaderboard";

const SUFFIXES: Partial<Record<Intl.LDMLPluralRule, string>> = { one: "st", two: "nd", few: "rd" };
const ordinals = new Intl.PluralRules("en", { type: "ordinal" });

/** "13th" in English. Other languages write their own form around the number. */
function place(rank: number): string {
  return getLocale() === "en" ? `${rank}${SUFFIXES[ordinals.select(rank)] ?? "th"}` : String(rank);
}

export const seconds = (ms: number): string => (ms / 1000).toFixed(3);

/** `filter` is the chosen car or class, `track` is absent where the page already names it. */
export function leaderboardTitle(own: boolean, filter: string | undefined, track: string | undefined): string {
  if (own) {
    if (filter) return track ? m.leaderboard_best_filter_at({ filter, track }) : m.leaderboard_best_filter({ filter });
    return track ? m.leaderboard_best_at({ track }) : m.leaderboard_best();
  }
  if (filter) return track ? m.leaderboard_fastest_filter_at({ filter, track }) : m.leaderboard_fastest_filter({ filter });
  return track ? m.leaderboard_fastest_at({ track }) : m.leaderboard_fastest_lap();
}

export function ownPlaceText(laps: readonly RankedLap[], own: RankedLap, filter: string | undefined): string {
  const standing = filter ? m.leaderboard_place_in({ place: place(own.rank), filter }) : m.leaderboard_place_all({ place: place(own.rank) });
  const ahead = laps[own.rank - 2];
  if (ahead) return `${standing} ${m.leaderboard_to_pass({ gap: seconds(own.lapTimeMs - ahead.lapTimeMs), driver: ahead.driver.displayName })}`;
  const behind = laps[own.rank];
  return behind ? `${standing} ${m.leaderboard_ahead_of({ gap: seconds(behind.lapTimeMs - own.lapTimeMs), driver: behind.driver.displayName })}` : standing;
}

export function noOwnLapText(fastest: RankedLap, filter: string | undefined, signedIn: boolean): string {
  const by = m.leaderboard_by({ driver: fastest.driver.displayName });
  if (!signedIn) return `${by} ${m.leaderboard_sign_in()}`;
  return `${by} ${filter ? m.leaderboard_no_lap_filter({ filter }) : m.leaderboard_no_lap()}`;
}
