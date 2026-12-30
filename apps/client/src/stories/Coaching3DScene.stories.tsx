import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { expect, fn } from "storybook/test";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { Coaching3DScene } from "@raceiq/session-analyse/ui";
import { useStoryApi } from "./story-api";

const COUNT = 900;
const steps = Array.from({ length: COUNT }, (_, index) => index);
const pointAt = (index: number, side = 0) => {
  const angle = (index / COUNT) * 2 * Math.PI;
  const radius = 330 + 70 * Math.sin(3 * angle) + 45 * Math.cos(2 * angle) + side;
  return { x: radius * 1.5 * Math.cos(angle), z: radius * Math.sin(angle) };
};
const distance = steps.reduce<number[]>((sums, index) => {
  const a = pointAt(index - 1), b = pointAt(index);
  return [...sums, index === 0 ? 0 : sums[index - 1]! + Math.hypot(b.x - a.x, b.z - a.z)];
}, []);
const length = distance.at(-1)! + 3;
const corners = [150, 420, 700].map((index, corner) => ({ corner, brake: distance[index - 45]!, apex: distance[index]!, throttle: distance[index + 25]! }));
const phaseAt = (at: number) => {
  const corner = corners.find(({ brake, throttle }) => at >= brake && at < throttle);
  if (!corner) return "full" as const;
  return at < corner.apex - 25 ? "brake" as const : "corner" as const;
};

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);

function StoryPage({ children }: { children: ReactNode }) {
  useStoryApi(() => ({ fetch: () => Response.json({ error: "Not part of this story" }, { status: 503 }) }));
  return <QueryClientProvider client={queryClient}><GameRouteProvider value="fm-2023">{children}</GameRouteProvider></QueryClientProvider>;
}

const meta = {
  component: Coaching3DScene,
  args: {
    gameId: "fm-2023", trackId: "2", carId: "1", lapId: 3, selectedCorner: 0, onSelectCorner: fn(), onExit: fn(),
    boundaries: { left: steps.map((index) => pointAt(index, -6)), right: steps.map((index) => pointAt(index, 6)) },
    racingLine: {
      status: "ready",
      line: { points: steps.map((index) => [pointAt(index).x, pointAt(index).z]), distance, speed: distance.map((at) => (phaseAt(at) === "full" ? 65 : phaseAt(at) === "brake" ? 45 : 30)), phase: distance.map(phaseAt), length },
      corners: corners.map(({ corner, brake, apex, throttle }) => ({ index: corner + 1, segmentKey: null, brakeAt: brake, apexAt: apex, fullThrottleAt: throttle, entrySpeed: 65, apexSpeed: 30, apexLateral: 15, entryBraking: 15 })),
      envelope: { binWidth: 5, bins: [], topSpeed: 70 }, generator: { limits: [], margin: 1, spacing: 3, frames: { used: 1, offTrack: 0 } }, predictedLapTime: 45,
      basis: { lapIds: [3], lapSetHash: "story", algorithmVersion: 1, computedAt: "2026-12-01T12:00:00Z" },
    },
    model: {
      corners: corners.map(({ corner, brake, apex, throttle }) => ({
        corner, label: `T${corner + 1}`, habit: corner === 2 ? "throttle-late" : "brake-early",
        brake: { target: brake, yours: brake - 25 }, minSpeed: { target: 108, yours: 99 }, apexDistance: apex, throttle: { target: throttle, yours: throttle + (corner === 2 ? 30 : 0) },
      })),
      habits: [{ id: "brake-early", average: 25, corners: [0, 1] }, { id: "throttle-late", average: 30, corners: [2] }],
    },
    habits: <div className="w-fit rounded-full bg-app-selected px-4 py-2 text-app-subtext text-app-text">Braking too early</div>,
    advice: <div className="rounded-app-card bg-app-card p-5 text-app-body text-app-text">Brake 25 m later in T1.</div>,
  },
  parameters: { layout: "fullscreen" },
  decorators: [
    (StoryView) => <StoryPage><div className="[container:workspace_/_inline-size] w-full bg-app-bg text-app-text"><div className="flex min-h-screen flex-col p-3.5"><StoryView /></div></div></StoryPage>,
  ],
} satisfies Meta<typeof Coaching3DScene>;
export default meta;
type Story = StoryObj<typeof meta>;

export const CornerView: Story = {};

export const WholeLap: Story = {
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Whole lap" }));
    await userEvent.click(await canvas.findByRole("button", { name: /^T3/ }));
    await expect(args.onSelectCorner).toHaveBeenCalledWith(2);
  },
};

export const GraphicsLost: Story = {
  play: async ({ canvas, canvasElement, userEvent, args }) => {
    canvasElement.querySelector("canvas")!.dispatchEvent(new Event("webglcontextlost"));
    await expect(await canvas.findByRole("alert")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Back to 2D" }));
    await expect(args.onExit).toHaveBeenCalled();
  },
};
