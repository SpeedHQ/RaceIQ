import { reduceDashboard } from "@raceiq/shared/racing/sessions/dashboard";
import type { LapMeta, SessionMeta, SessionRecap } from "@raceiq/shared/racing/sessions/types";
import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { type ComponentType, useState } from "react";
import { GameHomePage } from "@/components/home/GameHomePage";
import { HomePage } from "@/components/home/HomePage";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import hakoneClubTrackSvg from "@raceiq/game-fm-2023/assets/tracks/hakone-s-1641.track.svg?raw";
import { GameStoryScope } from "./GameStoryScope";

const GAME_ID = "fm-2023" as const;
const SESSION_ID = 9001;
const TRACK_ID = "1641";
const HAKONE_CLUB_CENTER_LINE_PATH = hakoneClubTrackSvg.match(/class="center-line"[^>]*\sd="([^"]+)"/)![1];
const HAKONE_CLUB_COORDINATES = HAKONE_CLUB_CENTER_LINE_PATH.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
const HAKONE_CLUB_OUTLINE = Array.from({ length: HAKONE_CLUB_COORDINATES.length / 2 }, (_, index) => ({
  x: HAKONE_CLUB_COORDINATES[index * 2],
  z: HAKONE_CLUB_COORDINATES[index * 2 + 1],
}));
const HAKONE_CLUB_TRACK_LENGTH = HAKONE_CLUB_OUTLINE.slice(1).reduce((length, point, index) => {
  const previous = HAKONE_CLUB_OUTLINE[index];
  return length + Math.hypot(point.x - previous.x, point.z - previous.z);
}, 0);

function makeLap(id: number, day: number, lapNumber: number, lapTime: number, isValid = true): LapMeta {
  return {
    id,
    sessionId: SESSION_ID,
    lapNumber,
    lapTime,
    isValid,
    classification: null,
    createdAt: `2026-07-${String(day).padStart(2, "0")}T18:2${lapNumber}:00.000Z`,
    gameId: GAME_ID,
    ownership: "mine",
    trackId: TRACK_ID,
    processing: { state: "ready", stage: null, error: null },
  };
}

const laps: LapMeta[] = [
  makeLap(910, 19, 1, 98.742),
  makeLap(911, 20, 2, 97.928),
  makeLap(912, 21, 3, 97.514),
  makeLap(913, 22, 4, 96.981),
  makeLap(914, 23, 5, 97.204),
  makeLap(915, 24, 6, 96.731),
  makeLap(916, 25, 7, 96.884),
  makeLap(917, 26, 8, 96.552),
  makeLap(918, 27, 9, 96.319),
  makeLap(919, 28, 10, 96.108),
  makeLap(920, 28, 11, 95.844),
  makeLap(921, 28, 12, 97.632, false),
];


const sessions: SessionMeta[] = [
  {
    id: SESSION_ID,
    carId: "201",
    trackId: TRACK_ID,
    createdAt: "2026-07-28T18:45:00.000Z",
    lapCount: laps.length,
    bestLapTime: 95.844,
    ownership: "mine",
    gameId: GAME_ID,
    processing: { state: "ready", stage: null, error: null },
  },
  {
    id: 9000,
    carId: "201",
    trackId: TRACK_ID,
    createdAt: "2026-07-26T18:30:00.000Z",
    lapCount: 0,
    bestLapTime: 0,
    sessionType: "Practice",
    gameId: GAME_ID,
    ownership: "mine",
    processing: { state: "ready", stage: null, error: null },
  },
  { id: 9100, carId: "201", trackId: TRACK_ID, createdAt: "2026-07-27T18:45:00.000Z", sessionType: "Race", resultClassification: "finished", resultOutcomeStatus: "confirmed", finishingPosition: 1, gameId: GAME_ID, ownership: "mine", processing: { state: "ready", stage: null, error: null } },
];

const recap: SessionRecap = {
  sessionId: SESSION_ID,
  gameId: GAME_ID,
  carName: "2023 Cadillac V-Series.R",
  trackName: "Hakone Club",
  carId: "201",
  trackId: TRACK_ID,
  createdAt: "2026-07-28T18:45:00.000Z",
  lapsValid: 11,
  lapsTotal: 12,
  bestLapSec: 95.844,
  bestLapId: 920,
  timeOnTrackSec: 1068.419,
  distanceM: 11_880,
  sparkline: laps.map((lap) => ({ lapNumber: lap.lapNumber, lapTimeSec: lap.lapTime, isValid: lap.isValid })),
  theoretical: {
    bestSectorTimes: [31.781, 32.044, 31.812],
    sumSec: 95.637,
    deltaToBestSec: 0.207,
  },
  sectorStarts: [0, 1 / 3, 2 / 3],
  improvementSec: 2.898,
  consistency: { stdDevSec: 0.642, rating: 4 },
  personalBest: { isNew: true, previousBestSec: 96.201 },
  sectors: [
    { index: 1, bestLapSec: 31.9, sessionBestSec: 31.781, allTimeBestSec: 31.84, status: "record" },
    { index: 2, bestLapSec: 32.044, sessionBestSec: 32.044, allTimeBestSec: 31.98, status: "session-best" },
    { index: 3, bestLapSec: 31.9, sessionBestSec: 31.812, allTimeBestSec: 31.75, status: "lost" },
  ],
};

const dashboardFixture = reduceDashboard(laps, sessions, {
  from: "2026-07-01T00:00:00.000Z",
  to: "2026-08-01T00:00:00.000Z",
}, {
  carNames: { [`${GAME_ID}:201`]: recap.carName },
  trackNames: { [`${GAME_ID}:${TRACK_ID}`]: recap.trackName },
  trackLengthsMeters: { [`${GAME_ID}:${TRACK_ID}`]: HAKONE_CLUB_TRACK_LENGTH },
});

function createQueryClient() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } },
  });
  queryClient.setQueryDefaults(["dashboard"], { initialData: dashboardFixture });

  queryClient.setQueryData(["laps", GAME_ID], laps);
  queryClient.setQueryData(["sessions", GAME_ID], sessions);
  queryClient.setQueryData(["settings"], { ...DEFAULT_DISPLAY_SETTINGS, driverName: "Alex", hiddenGames: [] });
  queryClient.setQueryData(["dashboard-recap", SESSION_ID, GAME_ID], recap);
  queryClient.setQueryData(["dashboard-cars", GAME_ID], [{ id: recap.carId }]);
  queryClient.setQueryData(["car-name", recap.carId, GAME_ID], recap.carName);
  queryClient.setQueryData(["track-name", TRACK_ID, GAME_ID], "Hakone Club");
  queryClient.setQueryData(["track-outline", TRACK_ID, GAME_ID], { points: HAKONE_CLUB_OUTLINE, source: "storybook" });
  const sectorBoundaries = { s1End: 1 / 3, s2End: 2 / 3, trackLength: HAKONE_CLUB_TRACK_LENGTH };
  queryClient.setQueryData(["track-sector-boundaries", TRACK_ID, GAME_ID], sectorBoundaries);
  queryClient.setQueryData(["track-sector-boundaries", 42, GAME_ID], sectorBoundaries);
  return queryClient;
}


function StoryProviders({ Story, gameId }: { Story: ComponentType; gameId: typeof GAME_ID | null }) {
  const [queryClient] = useState(createQueryClient);
  const [router] = useState(() => {
    const rootRoute = createRootRoute({ component: () => <div className="@container/workspace min-w-0"><Story /></div> });
    return createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: [gameId ? "/fm23" : "/"] }) });
  });
  const page = (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  return gameId ? <GameStoryScope gameId={gameId}>{page}</GameStoryScope> : page;
}

const meta = {
  title: "Dashboards/Home Dashboard",
  component: HomePage,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof HomePage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Home for all games, with a confirmed race result. */
export const AllGames: Story = { decorators: [(Story) => <StoryProviders Story={Story} gameId={null} />] };

/** Per-game home with deterministic sessions and recap fixtures. */
export const PerGame: Story = {
  render: () => <GameHomePage gameId={GAME_ID} />,
  decorators: [(Story) => <StoryProviders Story={Story} gameId={GAME_ID} />] };
