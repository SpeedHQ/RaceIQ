import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { expect, fn, screen, waitFor } from "storybook/test";
import { ImportLapsModal } from "@raceiq/setups/ui";
import type { ExperimentVersion, ImportableLap } from "@raceiq/setups/contracts";
import { useStoryApi } from "./story-api";

const lap = (id: number, lapTime: number, isValid: boolean, tuneName: string, createdAt: string, setupSummary: string): ImportableLap => ({
  id,
  sessionId: 1,
  lapNumber: id,
  lapTime,
  isValid,
  tuneName,
  createdAt,
  setupSummary,
  setupFingerprint: setupSummary,
  classification: null,
  carId: "42",
  trackId: "5",
  processing: { state: "ready", stage: null, error: null },
});

const history = [
  lap(1, 83.456, true, "Monza Low Drag", "2026-03-04 10:00:00", "Wing 5 / 7"),
  lap(2, 84.512, false, "Monza Low Drag", "2026-03-04 10:02:00", "Wing 5 / 7"),
  lap(3, 83.901, true, "Monza Race", "2026-02-18 19:41:00", "Wing 9 / 11"),
  lap(4, 90.125, false, "Monza Wet", "2025-11-20 18:30:00", "Wing 30 / 28"),
];

function StoryHost({ loadReply, children }: { loadReply: () => Response | Promise<Response>; children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }));
  useStoryApi(() => ({
    fetch: (request) => request.method === "POST" ? Response.json({ error: "Some laps already belong to another experiment" }, { status: 409 }) : loadReply(),
  }));
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const answering = (loadReply: () => Response | Promise<Response>): NonNullable<Story["decorators"]> => [(Story) => <StoryHost loadReply={loadReply}><Story /></StoryHost>];

const meta = {
  component: ImportLapsModal,
  args: { gameId: "acc", sessionId: 42, tests: [{ id: 7, label: "v2" } as ExperimentVersion], onClose: fn() },
} satisfies Meta<typeof ImportLapsModal>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { decorators: answering(() => Response.json(history)) };

export const Filtered: Story = {
  ...Default,
  play: async ({ userEvent }) => {
    await userEvent.click(await screen.findByRole("checkbox", { name: /Monza Wet/ }));
    await userEvent.type(screen.getByRole("searchbox"), "low drag");
    await expect(screen.queryByText("Monza Wet")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Select visible" }));
    await expect(screen.getByText("3 selected")).toBeVisible();
  },
};

export const NoMatches: Story = {
  ...Default,
  play: async ({ userEvent }) => {
    await userEvent.type(await screen.findByRole("searchbox"), "Spa");
    await expect(screen.getByText("No laps match these filters.")).toBeVisible();
    await expect(screen.getByRole("button", { name: "Select visible" })).toBeDisabled();
  },
};

export const GroupedBySetup: Story = {
  ...Default,
  args: { gameId: "f1-2025" },
  play: async ({ userEvent }) => {
    await userEvent.click(await screen.findByRole("button", { name: "Valid" }));
    await expect(screen.queryByText("Wing 30 / 28")).toBeNull();
    await userEvent.click(screen.getByRole("checkbox", { name: /^Wing 5/ }));
    await expect(screen.getByText("1 selected")).toBeVisible();
  },
};

export const ImportFailed: Story = {
  ...Default,
  play: async ({ args, userEvent }) => {
    await userEvent.click(await screen.findByRole("checkbox", { name: /Monza Race/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Import 1/ }));
    await waitFor(() => expect(screen.getByText("Some laps already belong to another experiment")).toBeVisible());
    await expect(screen.getByText("1 selected")).toBeVisible();
    await expect(args.onClose).not.toHaveBeenCalled();
  },
};

export const Empty: Story = { decorators: answering(() => Response.json([])) };

export const Loading: Story = { decorators: answering(() => new Promise<Response>(() => {})) };

export const LoadFailed: Story = { decorators: answering(() => Response.json({ error: "Database is busy" }, { status: 500 })) };
