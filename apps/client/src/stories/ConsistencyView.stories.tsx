import type { Meta, StoryObj } from "@storybook/tanstack-react";
import type { ComponentProps } from "react";
import { expect } from "storybook/test";
import type { AlignedLapTrace } from "@raceiq/analysis-core/racing/laps/alignment/types";
import { ConsistencyView } from "@raceiq/session-analyse/ui";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { alignedAnswer, EVEN_PACE, expectRetry, FAILED, LOADING, lapMeta, lapTrace, withAnswers } from "./lap-loss-story";

/** Metres per second laps 2 and 4 carry more (+) or less (-) than lap 3 at each apex. */
const LAP_2_PACE = [-0.6, -1.5, 1.4, -3, -4, -1.8, -0.4, -1.2];
const LAP_4_PACE = [-0.3, -0.8, 0.9, -2.6, -2.4, 0.4, -2.2, -0.1];

const TRACES = new Map([[2, lapTrace(2, LAP_2_PACE, 3)], [3, lapTrace(3, EVEN_PACE, 0)], [4, lapTrace(4, LAP_4_PACE, 1.5)]]);
/** Laps after the fourth repeat the traces of laps 2 and 4. */
const traceOf = (id: number): AlignedLapTrace => ({ ...(TRACES.get(id) ?? TRACES.get(id % 2 ? 2 : 4)!), lapId: id, lapNumber: id });
const sessionLap = (id: number): LapMeta => lapMeta(id, traceOf(id).lapTime);
const telemetry = (ids: number[]) => alignedAnswer(ids.map(traceOf), ids[0]!);

function reviewOf(laps: LapMeta[]) {
  return { gameId: "fm-2023", laps } as ComponentProps<typeof ConsistencyView>["review"];
}

const LAPS = [sessionLap(2), sessionLap(3), sessionLap(4)];

const meta = {
  component: ConsistencyView,
  args: { review: reviewOf(LAPS), focusLap: LAPS[1]!, coaching: { to: "/$gameid/sessions/$sessionId/analyse/coaching", params: { gameid: "fm23", sessionId: "7" }, search: (previous) => previous } },
  parameters: { layout: "fullscreen" },
  decorators: [(StoryView) => <div className="[container:workspace_/_inline-size] min-h-screen w-full bg-app-bg text-app-text"><StoryView /></div>],
} satisfies Meta<typeof ConsistencyView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AllLaps: Story = {
  decorators: withAnswers({ telemetry }),
  play: async ({ canvas, userEvent }) => {
    const corner = await canvas.findByRole("button", { name: /^T2/ });
    await userEvent.click(corner);
    await expect(corner).toHaveAttribute("aria-pressed", "true");
    await expect(canvas.getByRole("heading", { name: "T2" })).toBeVisible();
  },
};

export const OneLapAgainstTheoreticalBest: Story = {
  decorators: withAnswers({ telemetry }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Theoretical best" }));
    await userEvent.click(canvas.getByRole("button", { name: "Lap 3" }));
    await expect(canvas.getByText("on lap 3, against your theoretical best")).toBeVisible();
  },
};

export const SpeedOfOneLap: Story = {
  decorators: withAnswers({ telemetry }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Lap 2" }));
    await userEvent.click(canvas.getAllByRole("button", { name: "Speed" })[0]!);
    await expect(canvas.getByRole("heading", { name: "Speed" })).toBeVisible();
  },
};

export const ManyLapsWithSlowOnes: Story = {
  args: { review: reviewOf([...LAPS, ...Array.from({ length: 9 }, (_, index) => sessionLap(index + 5)), lapMeta(14, 60)]) },
  decorators: withAnswers({ telemetry }),
};

export const PartlyRecorded: Story = {
  args: { review: reviewOf([lapMeta(2, traceOf(2).lapTime + 1.5), sessionLap(3)]) },
  decorators: withAnswers({ telemetry }),
};

export const NoCorners: Story = { decorators: withAnswers({ corners: [], telemetry }) };

export const OneValidLap: Story = { args: { review: reviewOf([sessionLap(3)]) }, decorators: withAnswers({ telemetry }) };

export const Loading: Story = { decorators: withAnswers(LOADING) };

export const ErrorState: Story = {
  name: "Error",
  decorators: withAnswers(FAILED),
  play: expectRetry,
};
