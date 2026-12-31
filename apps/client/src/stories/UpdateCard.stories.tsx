import type { Meta, StoryObj } from "@storybook/tanstack-react";
import type { UpdateView } from "@raceiq/client-platform/stores/update";
import { UpdateCard } from "../components/UpdateCard";
import { UpdateTile } from "../components/UpdateTile";

const update: UpdateView = {
  stage: "available",
  version: "0.29.0",
  percent: 0,
  error: null,
  url: null,
  releases: [{ version: "0.29.0", date: "2026-12-24", notes: "### Features\n\n- Session analysis now opens on a Debrief showing your result and what to work on next." }],
  desktop: true,
  live: false,
};

function CardAndTile({ view, open }: { view: UpdateView; open: boolean }) {
  return (
    <div className="@container/shell h-screen bg-app-bg p-2 text-app-text">
      <div className="w-60"><UpdateTile update={view} open={open} onToggle={() => undefined} /></div>
      <UpdateCard update={view} open={open} />
    </div>
  );
}

const meta = { title: "Shell/UpdateCard", component: CardAndTile, args: { view: update, open: true } } satisfies Meta<typeof CardAndTile>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Available: Story = {};
export const Closed: Story = { args: { open: false } };
export const DuringSession: Story = { args: { view: { ...update, live: true } } };
export const Downloading: Story = { args: { view: { ...update, stage: "downloading", percent: 45 } } };
export const Failed: Story = { args: { view: { ...update, stage: "failed", error: "The desktop update for RaceIQ 0.29.0 is not published yet. Try again later." } } };
export const DownloadLink: Story = { args: { view: { ...update, stage: "link", url: "https://github.com/SpeedHQ/RaceIQ/releases/latest", desktop: false } } };
