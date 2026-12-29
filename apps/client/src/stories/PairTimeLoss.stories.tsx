import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect } from "storybook/test";
import { PairTimeLoss } from "@raceiq/session-analyse/ui";
import { alignedAnswer, EVEN_PACE, expectRetry, FAILED, LOADING, lapMeta, lapTrace, withAnswers } from "./lap-loss-story";

/** Metres per second lap A carries more (+) or less (-) than lap B at each apex. */
const LAP_A_PACE = [1.5, 0.4, -2.5, 2, 3, -1.2, 2.2, 0.1];

const traces = [lapTrace(3, LAP_A_PACE, 2), lapTrace(4, EVEN_PACE, 0)];
const telemetry = () => alignedAnswer(traces, 4);

const meta = {
  component: PairTimeLoss,
  args: { gameId: "fm-2023", lap: lapMeta(3, traces[0]!.lapTime), reference: lapMeta(4, traces[1]!.lapTime) },
  parameters: { layout: "fullscreen" },
  decorators: [(StoryView) => <div className="[container:workspace_/_inline-size] w-full bg-app-bg text-app-text"><div className="flex min-h-screen flex-col p-4 @5xl/workspace:h-screen @5xl/workspace:p-7"><StoryView /></div></div>],
} satisfies Meta<typeof PairTimeLoss>;
export default meta;
type Story = StoryObj<typeof meta>;

export const TwoLaps: Story = {
  decorators: withAnswers({ telemetry }),
  play: async ({ canvas, userEvent }) => {
    const corner = await canvas.findByRole("button", { name: /^T5/ });
    await userEvent.click(corner);
    await expect(corner).toHaveAttribute("aria-current", "true");
    await expect(canvas.getByRole("heading", { name: "T5" })).toBeVisible();
    await userEvent.click(corner);
    await userEvent.unhover(corner);
    await expect(canvas.getByRole("heading", { name: "T3" })).toBeVisible();
  },
};

export const PartlyRecorded: Story = {
  args: { lap: lapMeta(3, traces[0]!.lapTime + 2) },
  decorators: withAnswers({ telemetry }),
};

export const NoCorners: Story = { decorators: withAnswers({ corners: [], telemetry }) };

export const Loading: Story = { decorators: withAnswers(LOADING) };

export const ErrorState: Story = {
  name: "Error",
  decorators: withAnswers(FAILED),
  play: expectRetry,
};
