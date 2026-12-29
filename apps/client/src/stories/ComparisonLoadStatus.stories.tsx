import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect } from "storybook/test";
import { ComparisonLoadStatus } from "@/components/comparison/LapComparison";

const meta = {
  component: ComparisonLoadStatus,
  args: { loading: false, error: null, hasComparison: false },
  decorators: [(Story) => <div className="bg-app-bg p-6"><Story /></div>],
} satisfies Meta<typeof ComparisonLoadStatus>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {
  args: { loading: true },
  play: async ({ canvas }) => { await expect(canvas.getByRole("status", { name: "Loading comparison data..." })).toBeVisible(); },
};

export const ErrorState: Story = {
  name: "Error",
  args: { error: "Failed to load comparison data" },
  play: async ({ canvas }) => { await expect(canvas.getByRole("alert")).toHaveTextContent("Failed to load comparison data"); },
};

export const RefreshingLoadedComparison: Story = {
  args: { loading: true, hasComparison: true },
  play: async ({ canvas }) => { await expect(canvas.queryByRole("status")).toBeNull(); },
};
