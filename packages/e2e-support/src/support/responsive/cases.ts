import type { GameId } from "@raceiq/shared/games/ids";
export const RESPONSIVE_VIEWPORTS = [
  { name: "mobile", width: 390, height: 844 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1280, height: 800 },
] as const;

type ResponsiveViewportName = (typeof RESPONSIVE_VIEWPORTS)[number]["name"];

interface ResponsivePage {
  name: string;
  path: string;
  viewports?: readonly ResponsiveViewportName[];
  readyText?: string;
  seedReadyText?: string;
  requiresSeed?: boolean;
  liveGameId?: GameId;
  /** Label of the session review tab. Its path must contain `{sessionId}`, filled with a seeded ACC session. */
  sessionView?: SessionView;
}

export type SessionView = "Debrief" | "Track" | "Coaching" | "Time loss";

const DESKTOP_ONLY = ["desktop"] as const;

export const RESPONSIVE_PAGES: readonly ResponsivePage[] = [
  { name: "home", path: "/" },
  { name: "fm23-landing", path: "/fm23" },
  { name: "fm23-live", path: "/live", liveGameId: "fm-2023" },
  { name: "live-pit", path: "/live/pit", viewports: DESKTOP_ONLY, liveGameId: "fm-2023" },
  { name: "fm23-sessions", path: "/fm23/sessions" },
  { name: "fm23-sessions-list", path: "/fm23/sessions?view=list" },
  { name: "lmu-sessions", path: "/lmu/sessions" },
  { name: "fm23-analyse", path: "/fm23/sessions/analyse" },
  { name: "acc-session-debrief", path: "/acc/sessions/{sessionId}/analyse", sessionView: "Debrief" },
  { name: "acc-session-track", path: "/acc/sessions/{sessionId}/analyse/track", viewports: DESKTOP_ONLY, sessionView: "Track" },
  { name: "acc-session-coaching", path: "/acc/sessions/{sessionId}/analyse/coaching", viewports: DESKTOP_ONLY, sessionView: "Coaching" },
  { name: "acc-session-time-loss", path: "/acc/sessions/{sessionId}/analyse/time-loss", sessionView: "Time loss" },
  { name: "fm23-compare", path: "/fm23/compare" },
  { name: "fm23-cars", path: "/fm23/cars" },
  { name: "fm23-tracks", path: "/fm23/tracks" },
  { name: "fm23-track-detail", path: "/fm23/tracks/860/info", readyText: "Brand Hatch" },
  { name: "fm23-chats", path: "/fm23/chats" },
  { name: "fm23-driver", path: "/fm23/driver" },
  { name: "f125-experiments", path: "/f125/experiments", seedReadyText: "Demo setup experiment" },
  { name: "overlays-game", path: "/overlays/game" },
  { name: "fm23-setups", path: "/fm23/setups" },
  { name: "acc-setups", path: "/acc/setups" },
  { name: "f125-cars", path: "/f125/cars" },
  { name: "f125-tracks", path: "/f125/tracks" },

  // Game-specific variants share responsive shells with cases above. Capture
  // each once at canonical desktop size to verify adapter data, branding, and
  // route-specific composition without a game × viewport explosion.
  { name: "f125-landing", path: "/f125", viewports: DESKTOP_ONLY },
  { name: "acc-landing", path: "/acc", viewports: DESKTOP_ONLY },
  { name: "ac-evo-landing", path: "/ac-evo", viewports: DESKTOP_ONLY },
  { name: "iracing-landing", path: "/iracing", viewports: DESKTOP_ONLY },
  { name: "f125-live", path: "/live", viewports: DESKTOP_ONLY, liveGameId: "f1-2025" },
  { name: "acc-live", path: "/live", viewports: DESKTOP_ONLY, liveGameId: "acc" },
  { name: "ac-evo-live", path: "/live", viewports: DESKTOP_ONLY, liveGameId: "ac-evo" },
  { name: "iracing-live", path: "/live", viewports: DESKTOP_ONLY, liveGameId: "iracing" },
  { name: "acc-cars", path: "/acc/cars", viewports: DESKTOP_ONLY },
  { name: "ac-evo-cars", path: "/ac-evo/cars", viewports: DESKTOP_ONLY },
  { name: "iracing-cars", path: "/iracing/cars", viewports: DESKTOP_ONLY },
  { name: "acc-tracks", path: "/acc/tracks", viewports: DESKTOP_ONLY },
  { name: "ac-evo-tracks", path: "/ac-evo/tracks", viewports: DESKTOP_ONLY },
  { name: "iracing-tracks", path: "/iracing/tracks", viewports: DESKTOP_ONLY },
  { name: "f125-track-detail", path: "/f125/tracks/19/info", viewports: DESKTOP_ONLY, readyText: "Autodromo Hermanos Rodriguez" },
  { name: "acc-track-detail", path: "/acc/tracks/8/info", viewports: DESKTOP_ONLY, readyText: "Barcelona" },
  { name: "ac-evo-track-detail", path: "/ac-evo/tracks/%5B%22Barcelona%22%2C%22GP%22%5D/info", viewports: DESKTOP_ONLY, readyText: "Barcelona" },
  { name: "iracing-track-detail", path: "/iracing/tracks/18/info", viewports: DESKTOP_ONLY, readyText: "Road America" },
  { name: "f125-setups", path: "/f125/setups", viewports: DESKTOP_ONLY },
  { name: "ac-evo-setups", path: "/ac-evo/setups", viewports: DESKTOP_ONLY },
  { name: "ac-evo-setup-editor", path: "/ac-evo/setups/new" },
  { name: "lmu-setups", path: "/lmu/setups", viewports: DESKTOP_ONLY },
  { name: "lmu-setup-editor", path: "/lmu/setups/edit?path=Fuji%2Fbaseline.svm" },
  { name: "lmu-setup-guide", path: "/lmu/setups/guides", viewports: DESKTOP_ONLY },
  { name: "lmu-experiments", path: "/lmu/experiments", viewports: DESKTOP_ONLY },

  // Seeded data states. These cover real lap-heavy and experiment detail
  // compositions for every game.
  { name: "fm23-seeded-laps", path: "/fm23/tracks/5/laps", viewports: DESKTOP_ONLY, readyText: "Road America", requiresSeed: true },
  { name: "f125-seeded-laps", path: "/f125/tracks/19/laps", viewports: DESKTOP_ONLY, readyText: "Autodromo Hermanos Rodriguez", requiresSeed: true },
  { name: "acc-seeded-laps", path: "/acc/tracks/2/laps", viewports: DESKTOP_ONLY, readyText: "Brands Hatch", requiresSeed: true },
  { name: "ac-evo-seeded-laps", path: "/ac-evo/tracks/%5B%22Brands%20Hatch%22%2C%22GP%22%5D/laps", viewports: DESKTOP_ONLY, readyText: "Brands Hatch", requiresSeed: true },
  { name: "iracing-seeded-laps", path: "/iracing/tracks/99/laps", viewports: DESKTOP_ONLY, readyText: "Road America", requiresSeed: true },
  { name: "fm23-track-setups", path: "/fm23/tracks/860/setups", viewports: DESKTOP_ONLY, readyText: "Brand Hatch" },
  { name: "f125-track-setups", path: "/f125/tracks/19/setups", viewports: DESKTOP_ONLY, readyText: "Autodromo Hermanos Rodriguez" },
  { name: "f125-track-guide", path: "/f125/tracks/19/guide", viewports: DESKTOP_ONLY, readyText: "Autodromo Hermanos Rodriguez" },
  { name: "acc-track-setups", path: "/acc/tracks/2/setups", viewports: DESKTOP_ONLY, readyText: "Brands Hatch" },
  { name: "acc-track-guide", path: "/acc/tracks/2/guide", viewports: DESKTOP_ONLY, readyText: "Brands Hatch" },
  { name: "f125-experiment-detail", path: "/f125/experiments/1", viewports: DESKTOP_ONLY, readyText: "Demo setup experiment", requiresSeed: true },
  { name: "iracing-raw", path: "/iracing/raw", viewports: DESKTOP_ONLY },
];

interface ResponsiveInteractionCase {
  name: string;
  path: string;
  kind: string;
  mobileOnly: boolean;
  viewports?: readonly ResponsiveViewportName[];
}

export const RESPONSIVE_INTERACTION_CASES: readonly ResponsiveInteractionCase[] = [
  {
    name: "nav-drawer-open",
    path: "/fm23",
    kind: "nav-drawer",
    mobileOnly: true,
  },
  {
    name: "settings-modal",
    path: "/",
    kind: "settings",
    mobileOnly: false,
  },
  {
    name: "settings-language-menu",
    path: "/",
    kind: "settings-language",
    mobileOnly: false,
  },
  {
    name: "analyse-data-panel-loaded",
    path: "/f125/sessions/analyse",
    kind: "analyse-data-panel-loaded",
    mobileOnly: false,
    viewports: DESKTOP_ONLY,
  },
  {
    name: "analyse-actions-menu",
    path: "/fm23/sessions/analyse",
    kind: "analyse-actions",
    mobileOnly: false,
  },
  {
    name: "acc-track-racing-line-generated",
    path: "/acc/tracks/2",
    kind: "track-racing-line-generated",
    mobileOnly: false,
    viewports: DESKTOP_ONLY,
  },
  {
    name: "acc-replay-racing-line-corners",
    path: "/acc/sessions/analyse",
    kind: "replay-racing-line-corners",
    mobileOnly: false,
    viewports: DESKTOP_ONLY,
  },
  {
    name: "acc-replay-racing-line-grip",
    path: "/acc/sessions/analyse",
    kind: "replay-racing-line-grip",
    mobileOnly: false,
    viewports: DESKTOP_ONLY,
  },
  {
    name: "lmu-replay-half-loaded",
    path: "/lmu/sessions/analyse",
    kind: "replay-half-loaded",
    mobileOnly: false,
    viewports: DESKTOP_ONLY,
  },
  {
    name: "fm23-compare-replay-more-laps",
    path: "/fm23/compare",
    kind: "compare-replay-field",
    mobileOnly: false,
    viewports: DESKTOP_ONLY,
  },
] as const;


export const RESPONSIVE_SCREENSHOT_COUNT =
  RESPONSIVE_VIEWPORTS.reduce((count, viewport) => count + RESPONSIVE_PAGES.filter((page) => !page.viewports || page.viewports.includes(viewport.name)).length, 0) +
  RESPONSIVE_VIEWPORTS.reduce((count, viewport) => count + RESPONSIVE_INTERACTION_CASES.filter((screenshotCase) => (!screenshotCase.viewports || screenshotCase.viewports.includes(viewport.name)) && (!screenshotCase.mobileOnly || viewport.width < 768)).length, 0);
