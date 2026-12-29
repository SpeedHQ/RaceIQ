import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, fn } from "storybook/test";
import { CompareViewHeader } from "@/components/comparison/CompareViewHeader";

const meta = {
  component: CompareViewHeader,
  args: { bodyView: "spectate", onViewChange: fn(), spectateControlsRef: fn() },
  decorators: [(Story) => <div className="w-[48rem] bg-app-bg p-6 text-app-text"><Story /></div>],
} satisfies Meta<typeof CompareViewHeader>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Spectate: Story = {
  play: async ({ canvas, userEvent, args }) => {
    await expect(canvas.getByRole("tab", { name: "Spectate" })).toHaveAttribute("aria-selected", "true");
    await expect(canvas.queryByRole("button", { name: "AI Analysis" })).toBeNull();
    await userEvent.click(canvas.getByRole("tab", { name: "Focus View" }));
    await expect(args.onViewChange).toHaveBeenCalledWith("compare");
    await userEvent.keyboard("{ArrowRight}");
    await expect(args.onViewChange).toHaveBeenLastCalledWith("time-loss");
    await expect(canvas.getByRole("tab", { name: "Time loss" })).toHaveFocus();
  },
};

export const TimeLoss: Story = {
  args: { bodyView: "time-loss" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("tab", { name: "Time loss" })).toHaveAttribute("aria-selected", "true");
  },
};
