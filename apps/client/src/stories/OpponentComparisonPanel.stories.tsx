import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, fn } from "storybook/test";
import type { OpponentLapCatalog, OpponentLapComparison, OpponentLapSummary } from "@raceiq/lap-replay-contracts";
import type { LmuResolvedValueWire } from "@raceiq/shared/telemetry/lmu-context";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { OpponentComparisonPanel } from "../components/comparison/OpponentComparisonPanel";
import { OpponentQueryError } from "@raceiq/client-platform/hooks/opponents";

const resolved = (state: "ok" | "missing", value: number | null) => ({ state, value }) as unknown as LmuResolvedValueWire<number>;

const playerLap = { id: 1, lapNumber: 4, lapTime: 92.345, processing: { state: "ready", stage: "opponent-index", error: null } } as unknown as LapMeta;

const opponentLap: OpponentLapSummary = {
  opponentLapId: "opp-1",
  sessionKey: "session-1",
  vehicleId: 7,
  incarnation: 0,
  driverName: "A. Rivera",
  carName: "Toyota GR010",
  className: "Hypercar",
  lapNumber: 5,
  coverage: "complete",
  validity: "valid",
  lapTime: resolved("ok", 92.101),
  sectors: [],
  comparableSemanticIds: [],
  mode: "timing-only",
  reasons: [],
};

const readyCatalog: OpponentLapCatalog = {
  playerLapId: 1,
  sourceRevision: "rev-1",
  opponentRetention: "retained",
  opponentAvailability: "complete",
  indexState: "ready",
  sessions: [],
  laps: [opponentLap],
};

const sectorComparison: OpponentLapComparison = {
  playerLapId: 1,
  sourceRevision: "rev-1",
  opponent: opponentLap,
  mode: "timing-only",
  lapDeltaSeconds: resolved("ok", -0.244),
  sectorDeltas: [
    { semanticId: "lap.s1", deltaSeconds: resolved("ok", -0.12) },
    { semanticId: "lap.s2", deltaSeconds: resolved("ok", 0.081) },
    { semanticId: "lap.s3", deltaSeconds: resolved("ok", 0) },
    { semanticId: "lap.s4", deltaSeconds: resolved("missing", null) },
  ],
  traces: [],
};

const meta = {
  component: OpponentComparisonPanel,
  decorators: [(Story) => <div className="@container/workspace w-[40rem] bg-app-bg text-app-text"><Story /></div>],
  args: {
    catalog: readyCatalog,
    summary: undefined,
    comparison: undefined,
    loading: false,
    error: null,
    playerLap,
    processingLap: null,
    selectionValid: true,
    hasSelection: false,
    onRefreshStatus: fn(),
    onProcessingRefresh: fn(),
    replay: null,
  },
} satisfies Meta<typeof OpponentComparisonPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {
  args: { catalog: undefined, loading: true },
  play: async ({ canvas }) => { await expect(canvas.getByRole("status")).toBeVisible(); },
};

export const Queued: Story = {
  args: { catalog: { ...readyCatalog, indexState: "queued" } },
  play: async ({ canvas }) => { await expect(canvas.getByRole("status")).toHaveAttribute("data-opponent-state", "queued"); },
};

export const Building: Story = {
  args: { catalog: { ...readyCatalog, indexState: "building" } },
  play: async ({ canvas }) => { await expect(canvas.getByRole("status")).toHaveAttribute("data-opponent-state", "building"); },
};

export const IndexFailed: Story = {
  args: { catalog: { ...readyCatalog, indexState: "failed" } },
  play: async ({ canvas, userEvent, args }) => {
    await expect(canvas.getByRole("alert")).toHaveAttribute("data-opponent-state", "failed");
    await userEvent.click(canvas.getByRole("button"));
    await expect(args.onRefreshStatus).toHaveBeenCalled();
  },
};

export const LoadFailedWithRetry: Story = {
  args: { catalog: undefined, error: new Error("boom") },
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(args.onRefreshStatus).toHaveBeenCalled();
  },
};

export const SourceUnavailable: Story = {
  args: { error: new OpponentQueryError("changed", "SOURCE_CHANGED") },
  play: async ({ canvas }) => { await expect(canvas.getByRole("status")).toHaveAttribute("data-opponent-state", "source-changed"); },
};

export const Removed: Story = {
  args: { catalog: { ...readyCatalog, opponentRetention: "removed" } },
  play: async ({ canvas }) => { await expect(canvas.getByRole("status")).toHaveAttribute("data-opponent-state", "removed"); },
};

export const NotRecorded: Story = {
  args: { catalog: { ...readyCatalog, opponentRetention: "not-recorded" } },
  play: async ({ canvas }) => { await expect(canvas.getByRole("status")).toHaveAttribute("data-opponent-state", "not-recorded"); },
};

export const ReadyEmpty: Story = {
  args: { catalog: { ...readyCatalog, laps: [] } },
  play: async ({ canvas }) => { await expect(canvas.getByRole("status")).toHaveAttribute("data-opponent-state", "ready-empty"); },
};

export const ReadyWithSummary: Story = {
  args: { summary: opponentLap, comparison: sectorComparison },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("opponent-comparison")).toBeVisible();
    await expect(canvas.getByText("−0.244 s")).toBeVisible();
    await expect(canvas.getByText("+0.081 s")).toBeVisible();
  },
};
