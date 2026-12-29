import type { Meta, StoryObj } from "@storybook/tanstack-react";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { expect, fn, screen } from "storybook/test";
import { CompareFocusHeader } from "@/components/comparison/CompareFocusHeader";
import { CompareOverviewDialog } from "@/components/comparison/CompareOverviewDialog";

function lapMeta(id: number, lapTime: number): LapMeta {
  return {
    id, gameId: "acc", sessionId: 7, lapNumber: id, lapTime, isValid: true, classification: null, createdAt: "2026-12-01T12:00:00Z", carId: "1", trackId: "2",
    processing: { state: "ready", stage: null, error: null },
  } as LapMeta;
}

const laps = [lapMeta(3, 88.127), lapMeta(4, 89.29)];
const side = (lap: LapMeta | null) => ({ lap, cars: ["1"], carNames: new Map([["1", "Aston Martin V8 Vantage GT3"]]), carId: lap ? "1" : null, lapId: lap?.id ?? null, laps, onCarChange: fn(), onLapChange: fn() });
const overview = (disabledReason: string | null) => <CompareOverviewDialog look="pill" open={false} onOpenChange={fn()} disabledReason={disabledReason}>{null}</CompareOverviewDialog>;

const meta = {
  component: CompareFocusHeader,
  args: {
    track: { trackGroups: [{ trackId: "2", trackName: "Brands Hatch - GP", laps }], selectedTrack: "2", setSelectedTrack: fn() },
    lapA: side(laps[0]!), lapB: side(laps[1]!), overview: overview(null), tabs: { bodyView: "compare", onViewChange: fn() },
    aiPanelOpen: false, aiPanelDisabled: false, onAiPanelToggle: fn(), aiControlsRef: fn(),
  },
  parameters: { layout: "fullscreen" },
  decorators: [(Story) => <div className="[container:workspace_/_inline-size] w-full bg-app-bg text-app-text"><div className="p-4"><Story /></div></div>],
} satisfies Meta<typeof CompareFocusHeader>;
export default meta;
type Story = StoryObj<typeof meta>;

export const TwoLaps: Story = {
  play: async ({ canvas, userEvent, args }) => {
    await expect(canvas.getByRole("heading", { name: "Compare" })).toBeVisible();
    await expect(canvas.getByRole("combobox", { name: "Track" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Overview" })).toBeEnabled();
    await expect(canvas.getByText("−1.163 s")).toBeVisible();
    await userEvent.click(canvas.getByRole("tab", { name: "Spectate" }));
    await expect(args.tabs.onViewChange).toHaveBeenCalledWith("spectate");
    await userEvent.click(canvas.getByRole("button", { name: "AI Analysis" }));
    await expect(args.onAiPanelToggle).toHaveBeenCalledOnce();
  },
};

export const ChoosingLapB: Story = {
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Lap B/ }));
    await expect(await screen.findByRole("combobox", { name: "Car B" })).toBeVisible();
    await userEvent.click(screen.getByRole("combobox", { name: "Lap B" }));
    await userEvent.click(await screen.findByRole("option", { name: /^Lap 3/ }));
    await expect(args.lapB.onLapChange).toHaveBeenCalledWith(3);
  },
};

export const NoLapsChosen: Story = {
  args: { lapA: side(null), lapB: side(null), overview: overview("Select two laps to open the overview"), aiPanelDisabled: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Lap A" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Lap B" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Overview" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "AI Analysis" })).toBeDisabled();
  },
};

export const OpponentsAvailable: Story = {
  args: { reference: { referenceMode: "player", onReferenceModeChange: fn() } },
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Lap B/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Opponents" }));
    await expect(args.reference!.onReferenceModeChange).toHaveBeenCalledWith("opponent");
  },
};

export const AiPanelOpen: Story = {
  args: { aiPanelOpen: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "AI Analysis" })).toHaveAttribute("aria-expanded", "true");
  },
};

export const Narrow: Story = {
  decorators: [(Story) => <div className="w-[390px]"><Story /></div>],
  play: async ({ canvas }) => {
    const header = canvas.getByRole("heading", { name: "Compare" }).closest("header")!;
    await expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
  },
};
