import type { Meta, StoryObj } from "@storybook/tanstack-react";
import type { OpponentLapCatalog } from "@raceiq/lap-replay-contracts";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect } from "storybook/test";
import { OpponentLapReplay } from "../components/analyse/OpponentLapReplay";

const anchor = { id: 7, sessionId: 3, gameId: "lmu", lapNumber: 1, lapTime: 212.4, isValid: true, processing: { state: "ready", stage: null, error: null } } as LapMeta;

/** Every query is answered from the cache, so no story sends a request. */
function cacheWith(catalog: Partial<OpponentLapCatalog>): QueryClient {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  queryClient.setQueryData(["sessions", null], []);
  queryClient.setQueryData(["session-laps", "lmu", 3], [anchor]);
  queryClient.setQueryData(["opponent-lap-catalog", 7], {
    playerLapId: 7, sourceRevision: "r1", opponentRetention: "retained", opponentAvailability: "complete", indexState: "ready", sessions: [], laps: [], ...catalog,
  } satisfies OpponentLapCatalog);
  return queryClient;
}

function withCatalog(catalog: Partial<OpponentLapCatalog>): Pick<Story, "decorators"> {
  const queryClient = cacheWith(catalog);
  return {
    decorators: [(Story) => (
      <QueryClientProvider client={queryClient}>
        <GameRouteProvider value="lmu"><Story /></GameRouteProvider>
      </QueryClientProvider>
    )],
  };
}

const meta: Meta<typeof OpponentLapReplay> = {
  component: OpponentLapReplay,
  args: { anchor, opponentLapId: "full", sourceRevision: "r1" },
};
export default meta;
type Story = StoryObj<typeof OpponentLapReplay>;

export const WaitingForRecording: Story = withCatalog({ indexState: "waiting-finalization" });

export const PreparationFailed: Story = {
  ...withCatalog({ indexState: "failed" }),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Refresh status" })).toBeEnabled();
  },
};

export const OpponentDataRemoved: Story = withCatalog({ opponentRetention: "removed" });

export const NotRecorded: Story = withCatalog({ opponentRetention: "not-recorded" });

export const LapNotFound: Story = withCatalog({});
