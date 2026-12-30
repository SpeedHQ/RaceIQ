import { DotNumber } from "@raceiq/client-ui/dot-number";
import type { Meta, StoryObj } from "@storybook/tanstack-react";

const meta = {
  component: DotNumber,
  args: { value: "1:19.328", className: "text-app-visualization-emphasis text-app-text" },
} satisfies Meta<typeof DotNumber>;

export default meta;
type Story = StoryObj<typeof meta>;

export const LapTime: Story = {};
export const WithUnits: Story = { args: { value: "4 h 37 min" } };
export const WithSign: Story = { args: { value: "±0.69 s" } };
export const LargeCount: Story = { args: { value: "12,345" } };
export const Missing: Story = { args: { value: "—" } };
export const NarrowCard: Story = {
  decorators: [(Story) => <div className="w-24 rounded-app-card bg-app-card p-3"><Story /></div>],
  args: { value: "1:02:19.328" },
};
