import { DotFlag } from "@raceiq/client-ui/dot-flag";
import type { Meta, StoryObj } from "@storybook/tanstack-react";

const meta = {
  component: DotFlag,
  args: { className: "text-6xl text-app-text" },
} satisfies Meta<typeof DotFlag>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Waving: Story = {};
