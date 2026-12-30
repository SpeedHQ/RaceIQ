import { KpiStrip } from "@raceiq/session-analyse/ui";
import type { SessionRecap } from "@raceiq/shared/racing/sessions/types";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(["dashboard-cars", "fm-2023"], []);

const recap: SessionRecap = {
  sessionId: 9001,
  gameId: "fm-2023",
  carName: "2023 Cadillac V-Series.R",
  trackName: "Hakone Club",
  carId: "201",
  trackId: "1641",
  createdAt: "2026-07-28T18:45:00.000Z",
  weather: { kind: 0, rainPercent: 4 },
  lapsValid: 11,
  lapsTotal: 12,
  bestLapSec: 95.844,
  bestLapId: 920,
  timeOnTrackSec: 1068.419,
  distanceM: 11_880,
  sparkline: [],
  theoretical: { bestSectorTimes: [31.781, 32.044, 31.812], sumSec: 95.637, deltaToBestSec: 0.207 },
  sectorStarts: null,
  improvementSec: 2.898,
  consistency: { stdDevSec: 0.642, rating: 4 },
  personalBest: { isNew: true, previousBestSec: 96.201 },
  sectors: null,
};

const meta = {
  component: KpiStrip,
  args: { recap },
  decorators: [(Story) => <QueryClientProvider client={queryClient}><div className="@container/workspace max-w-2xl bg-app-bg p-4 text-app-text"><Story /></div></QueryClientProvider>],
} satisfies Meta<typeof KpiStrip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NewPersonalBest: Story = {};
export const SlowerThanBest: Story = { args: { recap: { ...recap, bestLapSec: 97.315, personalBest: { isNew: false, previousBestSec: 96.201 } } } };
export const NoValidLaps: Story = {
  args: { recap: { ...recap, weather: null, lapsValid: 0, bestLapSec: null, bestLapId: null, timeOnTrackSec: 0, theoretical: null, consistency: null, personalBest: null } },
};
