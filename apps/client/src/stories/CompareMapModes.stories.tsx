import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, fn } from "storybook/test";
import { CompareMapModes } from "@/components/comparison/CompareMapModes";

const meta = {
  component: CompareMapModes,
  args: {
    mode: "speed", onModeChange: fn(), unavailable: new Set(), gameName: "ACC",
    view: {
      legend: [{ text: "A faster", color: "var(--status-success)" }, { text: "Within 2 km/h", color: "var(--app-text)" }, { text: "A slower", color: "var(--status-danger)" }],
      note: "Labels: slowest speed in the corner, km/h",
    },
  },
  decorators: [(Story) => <div className="[container:workspace_/_inline-size] w-full bg-app-bg p-4 text-app-text"><Story /></div>],
} satisfies Meta<typeof CompareMapModes>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AllRecorded: Story = {
  play: async ({ canvas, userEvent, args }) => {
    await expect(canvas.getByRole("button", { name: "Speed" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(canvas.getByRole("button", { name: "Brake" }));
    await expect(args.onModeChange).toHaveBeenCalledWith("brake");
  },
};

export const SomeNotSent: Story = {
  args: { unavailable: new Set(["balance", "wear"]) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: /^Balance/ })).toBeDisabled();
    await expect(canvas.getAllByText("Not sent by ACC")).toHaveLength(2);
  },
};
