import type { TrackInfo, TrackSectors } from "@raceiq/shared/racing/tracks/track-info";
import type { ResolvedTrackGuide } from "@raceiq/shared/racing/tracks/guide/types";
import { TrackInfoPanel } from "@raceiq/tracks-catalogue/ui";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

const track: TrackInfo = {
  id: "2",
  name: "Brands Hatch",
  location: "Fawkham",
  country: "United Kingdom",
  variant: "GP",
  lengthKm: 3.88,
  hasOutline: true,
  createdAt: null,
  cornerCount: 3,
};

const sectors: TrackSectors = {
  totalDist: 3880,
  segments: [
    { type: "corner", name: "Paddock Hill Bend", number: 1, direction: "right", startFrac: 0.05, endFrac: 0.14, startIdx: 5, endIdx: 14 },
    { type: "corner", name: "Druids", number: 2, direction: "right", startFrac: 0.18, endFrac: 0.26, startIdx: 18, endIdx: 26 },
    { type: "straight", name: "Cooper Straight", startFrac: 0.36, endFrac: 0.44, startIdx: 36, endIdx: 44 },
    { type: "corner", name: "Clark Curve", number: 3, direction: "right", startFrac: 0.86, endFrac: 0.95, startIdx: 86, endIdx: 95 },
  ],
};

const guide: ResolvedTrackGuide = {
  id: "brands-hatch",
  character: "Fast, narrow circuit with large elevation changes.",
  corners: [
    { label: "Paddock Hill Bend (1)", type: "fast downhill right", technique: "Turn in early and let the car run out.", trap: "Braking too late over the crest.", numbers: [1], priority: true },
    { label: "Druids (2)", type: "slow uphill hairpin", technique: "Late apex.", trap: "Locking the fronts.", numbers: [2], priority: false },
  ],
};
queryClient.setQueryData(["track-guide", "2", "acc"], guide);
queryClient.setQueryData(["track-guide", "3", "acc"], null);

const meta = {
  component: TrackInfoPanel,
  args: { track, sectors, sectorBounds: { s1End: 0.352, s2End: 0.668 }, segSource: "curated", gameId: "acc" },
  decorators: [(Story) => <QueryClientProvider client={queryClient}><div className="@container/workspace bg-app-bg p-4 text-app-text"><Story /></div></QueryClientProvider>],
} satisfies Meta<typeof TrackInfoPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithGuide: Story = {};
export const LengthOnly: Story = { args: { track: { ...track, id: "3", cornerCount: null }, sectors: null, sectorBounds: null, segSource: "" } };
