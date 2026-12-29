import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, fn, screen } from "storybook/test";
import { CompareOverviewDialog } from "@/components/comparison/CompareOverviewDialog";

const meta = {
  component: CompareOverviewDialog,
  args: { open: false, onOpenChange: fn(), disabledReason: null, children: <p className="p-6 text-app-text">Lap 7 against lap 8</p> },
  decorators: [(Story) => <div className="bg-app-bg p-6"><Story /></div>],
} satisfies Meta<typeof CompareOverviewDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Overview" }));
    await expect(args.onOpenChange).toHaveBeenCalled();
  },
};

export const Pill: Story = { args: { look: "pill" } };

export const Open: Story = {
  args: { open: true },
  play: async () => {
    await expect(await screen.findByRole("dialog", { name: "Overview" })).toHaveTextContent("Lap 7 against lap 8");
  },
};

export const Disabled: Story = {
  args: { disabledReason: "Select two laps to open the overview" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Overview" })).toBeDisabled();
    await expect(canvas.getByText("Select two laps to open the overview")).toBeInTheDocument();
  },
};
