import type { Meta, StoryObj } from "@storybook/tanstack-react";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AnalyseTireWheelsPanel } from "../components/analyse/AnalyseTireWheelsPanel";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const units = { temp: (value: number) => value, tempLabel: "°C", thresholds: { cold: 75, warm: 115, hot: 150 } } as never;
const measured: SemanticAnalysisFrame = {
  values: {
    "tires.wheel-rotation-speed": [100, 101, 102, 103],
    "tire.temperature.surface.representative": [70, 92, 121, 155],
    "tires.tire-wear": [0.1, 0.35, 0.55, 0.8],
    "brakes.brake-temp": [500, 510, 300, 310],
    "tires.tire-pressure": [22, 24.5, 26, 30],
  },
  states: {},
  freshness: {},
};

const meta: Meta<typeof AnalyseTireWheelsPanel> = {
  component: AnalyseTireWheelsPanel,
  args: { frame: measured, gameId: "f1-2025", units, wearRate: { FL: 0.001, FR: 0.002, RL: 0.003, RR: 0.004 } },
  decorators: [(Story) => <QueryClientProvider client={queryClient}><div className="w-[22rem] p-4"><Story /></div></QueryClientProvider>],
};
export default meta;
type Story = StoryObj<typeof AnalyseTireWheelsPanel>;

export const SurfaceTemperature: Story = {};

export const TemperatureBands: Story = {
  args: {
    frame: {
      ...measured,
      values: {
        ...measured.values,
        "tire.temperature.surface.inner": [84, 85, 86, 87],
        "tire.temperature.surface.middle": [92, 93, 94, 95],
        "tire.temperature.surface.outer": [101, 102, 103, 104],
        "tire.temperature.core": [88, 89, 90, 91],
      },
    },
  },
};

export const PitReadings: Story = { args: { gameId: "iracing", wearRate: null } };

export const NoTelemetry: Story = {
  args: { frame: { values: {}, states: {}, freshness: {} }, wearRate: null },
};
