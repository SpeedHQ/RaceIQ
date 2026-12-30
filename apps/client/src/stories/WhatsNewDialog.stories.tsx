import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, fn, screen, waitFor } from "storybook/test";
import { WhatsNewDialog } from "../components/WhatsNewDialog";

const latest = { version: "0.30.0", date: "2027-01-04T12:00:00Z", notes: "### Features\n\n- RaceIQ now opens in its own window.\n- Compare up to 98 laps side by side.\n\n### Fixes\n\n- Sector times no longer reset after a pause." };
const earlier = { version: "0.29.1", date: "2026-12-20T12:00:00Z", notes: "### Fixes\n\n- Replay opens faster." };

const meta = { component: WhatsNewDialog, args: { releases: [latest], onClose: fn() } } satisfies Meta<typeof WhatsNewDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OneRelease: Story = {
  play: async ({ args, userEvent }) => {
    await expect(await screen.findByRole("dialog", { name: "What's new in RaceIQ 0.30.0" })).toHaveTextContent("RaceIQ now opens in its own window.");
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await expect(args.onClose).toHaveBeenCalledOnce();
  },
};

export const SkippedReleases: Story = { 
  args: { releases: [latest, earlier] },
  play: async () => {
    // Focusing the button below the notes instead would open them scrolled to the end.
    await waitFor(() => expect(screen.getByRole("button", { name: "Close" })).toHaveFocus());
  },
};
