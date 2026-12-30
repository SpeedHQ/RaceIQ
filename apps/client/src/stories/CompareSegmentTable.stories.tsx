import { createRef } from "react";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect } from "storybook/test";
import { CompareSegmentTable } from "@/components/comparison/CompareSegmentTable";
import type { SegmentTiming } from "@/components/comparison/CompareTrackMap";

const tableRef = createRef<HTMLTableSectionElement>();

const segments: SegmentTiming[] = [
  { name: "T1", type: "corner", timeA: 4.212, timeB: 4.389, startFrac: 0.02, endFrac: 0.08 },
  { name: "Back straight", type: "straight", timeA: 6.84, timeB: 6.71, startFrac: 0.08, endFrac: 0.2 },
  { name: "T2", type: "corner", timeA: 3.5, timeB: 3.5, startFrac: 0.2, endFrac: 0.26 },
];

const meta = {
  component: CompareSegmentTable,
  args: { segments, tableRef },
  decorators: [(Story) => <div className="flex h-72 w-96 flex-col bg-app-bg text-app-text"><Story /></div>],
} satisfies Meta<typeof CompareSegmentTable>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const ManySegments: Story = {
  args: { segments: Array.from({ length: 20 }, (_, index) => ({ ...segments[0]!, name: `T${index + 1}`, startFrac: index / 20, endFrac: (index + 1) / 20 })) },
  play: async ({ canvas }) => {
    const header = canvas.getByRole("columnheader", { name: "Segment" });
    const top = header.getBoundingClientRect().top;
    canvas.getByRole("cell", { name: "T20" }).scrollIntoView({ block: "nearest" });
    await expect(header.getBoundingClientRect().top).toBe(top);
  },
};

export const MissingTime: Story = {
  args: { segments: [segments[0]!, { ...segments[1]!, timeB: 0 }] },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("—").length).toBeGreaterThanOrEqual(2);
  },
};

export const EqualTimes: Story = {
  args: { segments: [segments[2]!] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("0.000 s")).toBeInTheDocument();
  },
};
