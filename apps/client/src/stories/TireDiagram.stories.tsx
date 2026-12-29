import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect } from "storybook/test";
import { TireDiagram } from "@raceiq/lap-replay/ui";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { GameId } from "@raceiq/shared/games/ids";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);

const DRIVING = {
  "motion.speed": 45, "motion.acceleration-x": 4, "motion.acceleration-z": -3, "motion.angular-velocity-y": 0.1, "inputs.steer": 30,
  "tires.tire-slip-ratio": [-0.02, -0.02, 0.03, 0.03], "tires.tire-slip-angle": [0.03, 0.03, 0.02, 0.02], "tires.normalized-tire-slip-angle": [0.3, 0.3, 0.2, 0.2],
  "tires.tire-radius": [0.33, 0.33, 0.33, 0.33], "tires.wheel-rotation-speed": [134, 134, 140, 140], "tires.tire-wear": [0.12, 0.15, 0.08, 0.09],
};
const SURFACE = { "tire.temperature.surface.representative": [92, 96, 84, 85] };
const PROFILE = {
  ...SURFACE,
  "tire.temperature.surface.inner": [98, 102, 89, 90], "tire.temperature.surface.middle": [92, 96, 84, 85], "tire.temperature.surface.outer": [86, 90, 80, 81],
};

function TireStory({ values, gameId = "fm-2023", readable = false }: { values: Record<string, unknown>; gameId?: GameId; readable?: boolean }) {
  return <div className="w-[420px] bg-app-bg p-4"><TireDiagram frame={{ values, states: {}, freshness: {} }} gameId={gameId} readable={readable} /></div>;
}

const meta = {
  component: TireStory,
  decorators: [(Story) => <QueryClientProvider client={queryClient}><Story /></QueryClientProvider>],
} satisfies Meta<typeof TireStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SurfaceOnly: Story = { args: { values: { ...DRIVING, ...SURFACE } } };

export const SurfaceAndCore: Story = { args: { values: { ...DRIVING, ...SURFACE, "tire.temperature.core": [88, 90, 82, 83] } } };

export const SurfaceProfile: Story = {
  args: { values: { ...DRIVING, ...PROFILE, "tire.temperature.core": [88, 90, 82, 83], "brakes.brake-temp": [420, 430, 310, 305] } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("img", { name: /^FL .*inner: 98°C.*core: 88°C/ })).toBeVisible();
  },
};

export const LargeText: Story = { args: { ...SurfaceProfile.args, readable: true } };

export const CarcassBands: Story = {
  args: {
    values: { ...DRIVING, ...SURFACE, "tire.temperature.carcass.left": [84, 86, 80, 81], "tire.temperature.carcass.middle": [90, 93, 84, 85], "tire.temperature.carcass.right": [95, 98, 88, 89] },
  },
};

export const FrontLockup: Story = {
  args: { values: { ...DRIVING, ...SURFACE, "tires.tire-slip-ratio": [-1, -1, 0, 0], "tires.wheel-rotation-speed": [0, 0, 136, 136] } },
};

export const NoTireData: Story = { args: { values: { "motion.speed": 45, "inputs.steer": 0 } } };
