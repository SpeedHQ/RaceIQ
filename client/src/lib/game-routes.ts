import { parseOptionalIdentityKey, parseOptionalNumber } from "@raceiq/frontend-pure/route-search";
import type { TuneReviewTrackTab } from "@raceiq/session-analyse/contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import { getAllGames, tryGetGame } from "@raceiq/shared/games/registry"
import type { ReleaseFeatureFlags } from "@raceiq/shared/platform/runtime/release-feature-flags";
import { clientReleaseFeatures } from "./release-features";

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
  view?: "compare" | "spectate";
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

export type TuneView = "overview" | `s${number}`;
export type TuneSearch = {
  session?: number | "live";
  lap?: number;
  view?: TuneView;
};

export type TuneReviewView = "overview" | "track" | `s${number}`;
export type TuneReviewSearch = {
  laps?: string;
  lap?: number;
  view?: TuneReviewView;
  tab?: TuneReviewTrackTab;
  trackTab?: TuneReviewTrackTab;
  versionId?: number;
};

export type GameRouteFeature = "driver" | "experiments" | "raw" | "setups" | "setupManager";

export type LiveDashboard = "forza" | "f1" | "acc" | "lmu";
const ROUTE_FEATURES: Record<GameRouteFeature, readonly string[]> = {
  driver: ["fm23", "f125", "acc", "ac-evo", "iracing", "ams2"],
  experiments: ["f125", "acc", "ac-evo"],
  raw: ["fm23", "f125", "acc", "ac-evo", "iracing", "lmu", "ams2"],
  setups: ["fm23", "f125", "acc", "ac-evo"],
  setupManager: ["acc", "ac-evo"],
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
    case "ams2":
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
    view: search.view === "spectate" ? "spectate" : search.view === "compare" ? "compare" : undefined,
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
  const view = search.view === "overview" || search.view === "track" || (typeof search.view === "string" && /^s[1-9]\d*$/.test(search.view)) ? search.view : undefined;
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

export function supportsGameFeature(prefix: string, feature: GameRouteFeature, flags: ReleaseFeatureFlags = clientReleaseFeatures): boolean {
  if (prefix === "f125" && feature === "experiments" && !flags.f1Experiments) return false;
  return ROUTE_FEATURES[feature].includes(prefix);
}
export function setupEngineerGameIdForRoutePrefix(prefix: string, flags: ReleaseFeatureFlags = clientReleaseFeatures): "acc" | "ac-evo" | "f1-2025" | undefined {
  if (!supportsGameFeature(prefix, "experiments", flags)) return undefined;
  return gameIdForRoutePrefix(prefix) as "acc" | "ac-evo" | "f1-2025";
}
export function setupManagerGameIdForRoutePrefix(prefix: string): "acc" | "ac-evo" | undefined {
  if (!supportsGameFeature(prefix, "setupManager")) return undefined;
  return gameIdForRoutePrefix(prefix) as "acc" | "ac-evo";
}
