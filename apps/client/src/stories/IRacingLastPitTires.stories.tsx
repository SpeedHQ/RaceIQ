import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LastPitTiresPanel } from "../components/iracing/LastPitTiresPanel";
import { fakeLastPitTires } from "./fakeData";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});

const meta: Meta<typeof LastPitTiresPanel> = {
  title: "Dashboards/IRacingLastPitTires",
  component: LastPitTiresPanel,
  decorators: [(Story) => (
    <QueryClientProvider client={queryClient}>
      <div className="max-w-4xl bg-app-bg p-4 text-app-text"><Story /></div>
    </QueryClientProvider>
  )],
};

export default meta;
type Story = StoryObj<typeof LastPitTiresPanel>;

/** Temperatures changed at the latest stop; wear has not changed for the whole stint. */
export const LongStint: Story = { args: { tires: fakeLastPitTires } };

/** One tire without a reading leaves the other three visible. */
export const MissingTire: Story = {
  args: {
    tires: {
      carcassMiddleC: { wheels: { fl: 90, fr: null, rl: 88, rr: 89 }, unchangedForMs: 42_000 },
      wear: { wheels: { fl: 0.12, fr: null, rl: 0.1, rr: 0.11 }, unchangedForMs: 42_000 },
    },
  },
};

/** Before the first pit reading of a session. */
export const NoReading: Story = { args: { tires: {} } };
