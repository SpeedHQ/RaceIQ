import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, fn } from "storybook/test";
import type { TrackBoundaries, TrackInfo, TrackSectors } from "@raceiq/shared/racing/tracks/track-info";
import { TrackDetail } from "@raceiq/tracks-catalogue/ui";
import { SignedInPage } from "./fixtures/signed-in-page";
import { GameStoryScope } from "./GameStoryScope";

const TRACK: TrackInfo = { id: "110", name: "Fixture Ring", location: "Town", country: "DE", variant: "GP", lengthKm: 4.2, hasOutline: true, createdAt: "2026-01-02 12:00:00", cornerCount: 2 };

/** An oval circuit, `offset` metres outside its middle. */
const oval = (offset = 0) => Array.from({ length: 120 }, (_, index) => {
  const angle = index / 120 * Math.PI * 2;
  return { x: Math.cos(angle) * (400 + offset), z: Math.sin(angle) * (220 + offset) };
});

const EDGES: TrackBoundaries = { leftEdge: oval(12), rightEdge: oval(-12), pitLane: oval(-30).slice(0, 20), coordSystem: "standard-xyz" };
const SEGMENTS: TrackSectors = {
  totalDist: 4200,
  segments: [
    { type: "corner", name: "Harbour", number: 1, startFrac: 0, endFrac: 0.3, startIdx: 0, endIdx: 36 },
    { type: "straight", name: "", startFrac: 0.3, endFrac: 0.5, startIdx: 36, endIdx: 60 },
    { type: "corner", name: "", number: 2, startFrac: 0.5, endFrac: 0.8, startIdx: 60, endIdx: 96 },
    { type: "straight", name: "", startFrac: 0.8, endFrac: 1, startIdx: 96, endIdx: 119 },
  ],
};

const NoSetupSettings = () => null;

function TrackDebugStory({ boundaries, onBack }: { boundaries: TrackBoundaries | null; onBack: () => void }) {
  const createAnswers = () => ({
    "GET /api/track-sectors/110": { ...SEGMENTS, source: "named" },
    "GET /api/track-sector-boundaries/110": { s1End: 0.3, s2End: 0.65 },
    "GET /api/track-outline/110": oval(),
    "GET /api/track-boundaries/110": boundaries,
    "GET /api/tracks/110/all-laps": [],
  });
  return (
    <SignedInPage createAnswers={createAnswers}>
      <GameStoryScope gameId="acc">
        <main className="@container/workspace h-screen bg-app-bg text-app-text">
          <TrackDetail track={TRACK} layouts={[TRACK]} tab="debug" onTabChange={() => {}} onLayoutChange={() => {}} onBack={onBack} SetupSettingsPanel={NoSetupSettings} />
        </main>
      </GameStoryScope>
    </SignedInPage>
  );
}

const meta = {
  component: TrackDebugStory,
  parameters: { layout: "fullscreen" },
  args: { boundaries: EDGES, onBack: fn() },
} satisfies Meta<typeof TrackDebugStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Both edges and the pit lane, with every segment named. */
export const Segments: Story = {};

export const Sectors: Story = {
  play: async ({ canvas, userEvent }) => {
    // The debug tab exists only in development builds.
    if (!import.meta.env.DEV) return;
    await userEvent.click(await canvas.findByRole("button", { name: "Segments" }));
    await expect(canvas.getByRole("button", { name: "Sectors" })).toBeVisible();
  },
};

/** Without measured edges the map shows the recorded line. */
export const RecordedLineOnly: Story = { args: { boundaries: null } };
