import { parseOptionalIdentityKey, parseOptionalNumber } from "@raceiq/frontend-pure/route-search";
import type { TuneReviewTrackTab } from "@raceiq/shared/racing/tuning/review-tab";
import type { GameId } from "@raceiq/shared/games/ids";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { getAllGames, tryGetGame } from "@raceiq/shared/games/registry"

export const COMPARE_BODY_VIEWS = ["summary", "spectate", "compare", "time-loss"] as const;
export type CompareBodyView = (typeof COMPARE_BODY_VIEWS)[number];

export type CompareSearch = {
  track?: string;
  layout?: string;
  carA?: string;
  carB?: string;
  lapA?: number;
  lapB?: number;
  opponentLap?: string;
  opponentRevision?: string;
  reference?: "player" | "opponent";
  cursor?: number;
  ai?: number;
  view?: CompareBodyView;
  /** 1 while the laps are still being picked, also when both are chosen. */
  pick?: 1;
};
export function compareTrackFromSearch(track: unknown, layoutValue: unknown): string | undefined {
  const layout = parseOptionalIdentityKey(layoutValue);
  if (layout == null) return parseOptionalIdentityKey(track);
  const name = typeof track === "string" ? track : undefined;
  return name == null ? undefined : JSON.stringify([name, layout]);
}
export function compareTrackSearch(trackId: string | null): { track?: string; layout?: string } {
  if (trackId == null) return { track: undefined, layout: undefined };
  try {
    const parts: unknown = JSON.parse(trackId);
    if (Array.isArray(parts) && parts.length === 2 && parts.every((part) => typeof part === "string" && part.length > 0)) {
      return { track: parts[0], layout: parts[1] };
    }
  } catch {}
  return { track: trackId, layout: undefined };
}

type TuneView = "overview" | `s${number}`;
type TuneSearch = {
  session?: number | "live";
  lap?: number;
  view?: TuneView;
};

type TuneReviewView = "overview" | "issues" | "track" | "time-loss" | "coaching" | `s${number}`;
type TuneReviewSearch = {
  laps?: string;
  lap?: number;
  view?: TuneReviewView;
  tab?: TuneReviewTrackTab;
  trackTab?: TuneReviewTrackTab;
  versionId?: number;
};

export type GameRouteFeature = "driver" | "experiments" | "leaderboard" | "paint-shop" | "raw" | "setups" | "strategy";

type LiveDashboard = "forza" | "f1" | "acc" | "iracing" | "lmu";
const ROUTE_FEATURES: Record<GameRouteFeature, readonly string[]> = {
  driver: ["fm23", "f125", "acc", "ac-evo", "iracing", "ams2"],
  experiments: ["f125", "acc", "ac-evo", "lmu"],
  leaderboard: ["ac-evo"],
  "paint-shop": ["ac-evo"],
  raw: ["fm23", "f125", "acc", "ac-evo", "iracing", "lmu", "ams2"],
  setups: ["fm23", "f125", "acc", "ac-evo", "lmu"],
  strategy: ["fm23", "f125", "acc", "ac-evo", "iracing", "lmu"],
};

export function gameIdForRoutePrefix(prefix: string): GameId | undefined {
  return getAllGames().find((game) => game.routePrefix === prefix)?.id;
}

export function gameIdForPathname(pathname: string): GameId | null {
  return getAllGames().find((game) => pathname === `/${game.routePrefix}` || pathname.startsWith(`/${game.routePrefix}/`))?.id ?? null;
}

/** Select the existing dashboard implementation for a registered game. */
export function liveDashboardForGame(gameId: GameId): LiveDashboard {
  switch (gameId) {
    case "fm-2023":
      return "forza";
    case "f1-2025":
      return "f1";
    case "acc":
    case "ac-evo":
      return "acc";
    case "iracing":
      return "iracing";
    case "ams2":
    case "gt7":
    case "raceroom":
      return "forza";
    case "lmu":
      return "lmu";
    default:
      throw new Error(`Unsupported live dashboard game: ${gameId}`);
  }
}

export function routePrefixForGameId(gameId: string): string | undefined {
  return tryGetGame(gameId)?.routePrefix;
}


export function validateCompareSearch(search: Record<string, unknown>): CompareSearch {
  return {
    ...compareTrackSearch(compareTrackFromSearch(search.track, search.layout ?? search.trackLayout) ?? null),
    carA: parseOptionalIdentityKey(search.carA),
    carB: parseOptionalIdentityKey(search.carB),
    lapA: parseOptionalNumber(search.lapA),
    lapB: parseOptionalNumber(search.lapB),
    opponentLap: typeof search.opponentLap === "string" && search.opponentLap.length > 0 ? search.opponentLap : undefined,
    opponentRevision: typeof search.opponentRevision === "string" && search.opponentRevision.length > 0 ? search.opponentRevision : undefined,
    reference: search.reference === "opponent" ? "opponent" : search.reference === "player" ? "player" : undefined,
    cursor: parseOptionalNumber(search.cursor),
    ai: parseOptionalNumber(search.ai),
    view: COMPARE_BODY_VIEWS.find((view) => view === search.view),
    pick: search.pick === 1 || search.pick === "1" ? 1 : undefined,
  };
}


export function validateTuneSearch(search: Record<string, unknown>): TuneSearch {
  const view = search.view === "overview" || (typeof search.view === "string" && /^s[1-9]\d*$/.test(search.view)) ? search.view : undefined;
  return {
    session: search.session === "live" ? "live" : parseOptionalNumber(search.session),
    lap: parseOptionalNumber(search.lap),
    view: view as TuneView | undefined,
  };
}
export function validateTuneReviewSearch(search: Record<string, unknown>): TuneReviewSearch {
  const view = search.view === "overview" || search.view === "issues" || search.view === "track" || search.view === "time-loss" || search.view === "coaching" || (typeof search.view === "string" && /^s[1-9]\d*$/.test(search.view)) ? search.view : undefined;
  const requestedTab = search.tab ?? search.trackTab;
  const tab =
    requestedTab === "consistency" ||
    requestedTab === "braking" ||
    requestedTab === "throttle" ||
    requestedTab === "dynamics" ||
    requestedTab === "fuel" ||
    requestedTab === "suspension"
      ? requestedTab
      : undefined;
  return {
    laps: typeof search.laps === "string" ? search.laps : undefined,
    lap: parseOptionalNumber(search.lap),
    view: view as TuneReviewView | undefined,
    tab,
    trackTab: tab,
    versionId: parseOptionalNumber(search.versionId),
  };
}

export function supportsGameFeature(prefix: string, feature: GameRouteFeature): boolean {
  if (prefix === "f125" && feature === "experiments" && !featureFlags().f1Experiments) return false;
  if (feature === "leaderboard" && !featureFlags().leaderboard) return false;
  if (feature === "strategy" && !featureFlags().racePlanner) return false;
  return ROUTE_FEATURES[feature].includes(prefix);
}
export function setupEngineerGameIdForRoutePrefix(prefix: string): "acc" | "ac-evo" | "lmu" | "f1-2025" | undefined {
  if (!supportsGameFeature(prefix, "experiments")) return undefined;
  return gameIdForRoutePrefix(prefix) as "acc" | "ac-evo" | "lmu" | "f1-2025";
}
