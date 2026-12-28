import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { DEMO_CAR } from "@raceiq/client-platform/models/car-models";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect } from "storybook/test";
import { CarWireframe } from "../components/CarWireframe";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const frame: SemanticAnalysisFrame = {
  values: {
    "motion.speed": 58,
    "motion.position-x": 120,
    "motion.position-z": 240,
    "motion.yaw": 1.1,
    "tire.temperature.surface.representative": [92, 95, 89, 91],
    "suspension.norm-suspension-travel": [0.5, 0.5, 0.5, 0.5],
  },
  states: {},
  freshness: {},
};
const unplacedFrame: SemanticAnalysisFrame = { values: { "motion.speed": 58 }, states: {}, freshness: {} };
const sceneOf = (current: SemanticAnalysisFrame) => {
  const telemetry = [current];
  return {
    frame: current,
    telemetry,
    source: { framesRef: { current: telemetry }, cursorRef: { current: 0 }, playing: false, playbackSpeed: 1, seekGeneration: 0, recording: false },
  };
};

const meta: Meta<typeof CarWireframe> = {
  component: CarWireframe,
  parameters: { layout: "fullscreen" },
  args: { ...sceneOf(frame), cursorIdx: 0, gameId: "fm-2023", carModel: DEMO_CAR, protectedDataEnabled: false },
  decorators: [(Story) => <QueryClientProvider client={queryClient}><div className="flex h-screen w-screen bg-app-bg"><Story /></div></QueryClientProvider>],
};
export default meta;
type Story = StoryObj<typeof CarWireframe>;

export const Replay: Story = {};

export const WithoutControls: Story = { args: { hideControls: true } };

export const TrackPlacementUnavailable: Story = { args: { ...sceneOf(unplacedFrame), gameId: "iracing" } };

export const CarViewer: Story = {
  args: { minimal: true, carId: "1" },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Edit Model" }));
    await expect(canvas.getByRole("slider")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(canvas.getByRole("button", { name: "Edit Model" })).toBeVisible();
  },
};
