import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CornerTargetsPanel, GripEnvelopePanel } from "@raceiq/lap-replay/ui";
import type { LapRacingLineComparison, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { TooltipProvider } from "@raceiq/client-ui/tooltip";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { computingLine, insufficientLine, readyLap, readyLine, segmentLabel, unavailableLine } from "./racing-line-fixtures";

function failQueries(client: QueryClient, queryKeys: unknown[][]) {
  const error = new Error("Racing line unavailable");
  for (const queryKey of queryKeys) client.getQueryCache().build(client, { queryKey }).setState({ status: "error", error, errorUpdateCount: 1, errorUpdatedAt: Date.now() });
}

function clientFor(line: PersonalRacingLine | undefined, lap: LapRacingLineComparison | undefined, isError = false): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, refetchOnMount: false, refetchOnWindowFocus: false, refetchOnReconnect: false } } });
  client.setQueryData(["settings"], DEFAULT_DISPLAY_SETTINGS);
  const lineKey = ["racing-line", "acc", "2", "34"];
  const lapKey = ["lap-racing-line", "acc", 1, line?.status === "ready" ? line.basis.lapSetHash : undefined];
  if (isError) {
    failQueries(client, [lineKey, lapKey]);
  } else {
    client.setQueryData(lineKey, line);
    client.setQueryData(lapKey, lap);
  }
  return client;
}

function Harness({ line, lap, grip, isError }: { line: PersonalRacingLine | undefined; lap: LapRacingLineComparison | undefined; grip?: boolean; isError?: boolean }) {
  const [client] = useState(() => clientFor(line, lap, isError));
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <div className="w-[28rem] bg-app-bg p-2">
          {grip ? <GripEnvelopePanel gameId="acc" trackId="2" carId="34" /> : <CornerTargetsPanel gameId="acc" lapId={1} trackId="2" carId="34" segmentLabel={segmentLabel} onSeekDistance={() => {}} />}
        </div>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

const meta: Meta = { title: "Replay/RacingLinePanel" };
export default meta;
type Story = StoryObj;

export const CornerTargetsReady: Story = { render: () => <Harness line={readyLine} lap={readyLap} /> };
export const CornerTargetsComputing: Story = { render: () => <Harness line={computingLine} lap={{ status: "computing", retryAfterMs: 1_000_000 }} /> };
export const CornerTargetsUnavailable: Story = { render: () => <Harness line={unavailableLine} lap={{ status: "unavailable", reason: "unsupported-game" }} /> };
export const GripReady: Story = { render: () => <Harness grip line={readyLine} lap={readyLap} /> };
export const GripInsufficientData: Story = { render: () => <Harness grip line={insufficientLine} lap={readyLap} /> };
export const CornerTargetsError: Story = { render: () => <Harness isError line={undefined} lap={undefined} /> };
