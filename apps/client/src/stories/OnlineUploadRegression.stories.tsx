import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { OnlineState, UploadPage } from "@raceiq/online/contracts";
import { SharedLaps } from "@raceiq/online/ui";
import { OnlineHostProvider as RaceIqOnlineProvider } from "../features/online-host";
import { createOnlineFixtureHost, publicFixture } from "./raceiq-online-fixtures";
import { m } from "@raceiq/client-platform/messages";

function UploadRegression() {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }));
  const [requests, setRequests] = useState<Record<"queue" | "history", string | null>>({ queue: null, history: null });
  const [fixture, setFixture] = useState(() => {
    const base = createOnlineFixtureHost(publicFixture);
    let currentState: OnlineState = publicFixture;
    let failState = false;
    const fixtureHost = {
      ...base,
      port: {
        ...base.port,
        async getState() {
          if (failState) throw new Error("forced state failure");
          return currentState;
        },
      },
      async getUploads(view: "queue" | "history", cursor: string | null, context: Parameters<typeof base.getUploads>[2]) {
        setRequests((current) => ({ ...current, [view]: cursor }));
        return { schemaVersion: 2, accountEpoch: context.accountEpoch, items: [], nextCursor: cursor === null ? "page-2" : null, observedAt: "2026-10-12T12:00:00Z", stale: false } satisfies UploadPage;
      },
    };
    return {
      host: fixtureHost,
      failState: () => { failState = true; },
      restoreState: () => { failState = false; },
      switchAccount: () => { currentState = { ...currentState, accountEpoch: "preview-account-2", revision: currentState.revision + 1 }; },
    };
  });
  return <QueryClientProvider client={queryClient}><RaceIqOnlineProvider host={fixture.host}>
    <button onClick={() => { fixture.failState(); void queryClient.invalidateQueries({ queryKey: ["raceiq-online"] }); }}>Force state failure</button>
    <button onClick={() => { fixture.restoreState(); void queryClient.invalidateQueries({ queryKey: ["raceiq-online"] }); }}>Restore state</button>
    <button onClick={() => { fixture.switchAccount(); void queryClient.invalidateQueries({ queryKey: ["raceiq-online"] }); }}>Switch account</button>
    <SharedLaps />
    <output data-testid="last-upload-request">{`queue:${requests.queue} history:${requests.history}`}</output>
  </RaceIqOnlineProvider></QueryClientProvider>;
}

const meta = { title: "Regression/Online Upload", component: UploadRegression, parameters: { layout: "fullscreen" } } satisfies Meta<typeof UploadRegression>;
export default meta;
type Story = StoryObj<typeof meta>;
export const HistoryPageSurvivesStateFailureAndResetsForAccount: Story = {
  render: () => <UploadRegression />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const request = () => canvas.getByTestId("last-upload-request");
    const history = within(await canvas.findByRole("group", { name: m.online_laps_sent() }));
    await userEvent.click(history.getByRole("button", { name: m.online_page_next() }));
    await waitFor(async () => await expect(request()).toHaveTextContent("queue:null history:page-2"));
    await userEvent.click(canvas.getByRole("button", { name: "Force state failure" }));
    await waitFor(async () => await expect(canvas.getByText(m.online_queue_stale())).toBeVisible());
    await expect(request()).toHaveTextContent("queue:null history:page-2");
    await userEvent.click(canvas.getByRole("button", { name: "Restore state" }));
    await waitFor(async () => await expect(request()).toHaveTextContent("queue:null history:page-2"));
    await userEvent.click(canvas.getByRole("button", { name: "Switch account" }));
    await waitFor(async () => await expect(request()).toHaveTextContent("queue:null history:null"));
    await canvasElement.setAttribute("data-scenario", "passed");
  },
};
