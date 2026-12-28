import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, fn } from "storybook/test";
import { CompareViewHeader } from "@/components/comparison/CompareViewHeader";

const meta = {
  component: CompareViewHeader,
  args: { bodyView: "compare", onViewChange: fn(), spectateControlsRef: fn(), aiPanelOpen: false, aiPanelDisabled: false, onAiPanelToggle: fn(), aiControlsRef: fn() },
  decorators: [(Story) => <div className="w-[48rem] bg-app-bg p-6 text-app-text"><Story /></div>],
} satisfies Meta<typeof CompareViewHeader>;
export default meta;
type Story = StoryObj<typeof meta>;

export const FocusView: Story = {
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "AI Analysis" }));
    await expect(args.onAiPanelToggle).toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("tab", { name: "Focus View" }));
    await userEvent.keyboard("{ArrowRight}");
    await expect(args.onViewChange).toHaveBeenLastCalledWith("time-loss");
    await expect(canvas.getByRole("tab", { name: "Time loss" })).toHaveFocus();
  },
};

export const AiPanelOpen: Story = {
  args: { aiPanelOpen: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "AI Analysis" })).toHaveAttribute("aria-expanded", "true");
  },
};

export const WithoutComparison: Story = {
  args: { aiPanelDisabled: true },
  play: async ({ canvas }) => { await expect(canvas.getByRole("button", { name: "AI Analysis" })).toBeDisabled(); },
};

export const Spectate: Story = {
  args: { bodyView: "spectate" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("tab", { name: "Spectate" })).toHaveAttribute("aria-selected", "true");
    await expect(canvas.queryByRole("button", { name: "AI Analysis" })).toBeNull();
  },
};
