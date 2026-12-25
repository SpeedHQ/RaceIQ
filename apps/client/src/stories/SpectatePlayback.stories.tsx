import { useMemo } from "react";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect } from "storybook/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SpectatePlayback } from "@raceiq/lap-replay/ui";
import type { ReplaySession, SpectateController, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { LapReplayHostProvider } from "../features/lap-replay-host";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { lapA, lapB, session, snapshotAt } from "./fixtures/spectate-laps";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);

const SECTOR_SHARES = [0.36, 0.38, 0.26];
function withSectors(pair: ReplaySession, shares: readonly number[] = SECTOR_SHARES): ReplaySession {
  const sectors = (duration: number) => shares.map((share) => duration * share);
  return {
    ...pair,
    comparison: {
      ...pair.comparison,
      lapA: { ...pair.comparison.lapA, sectorTimes: sectors(lapA.duration) },
      lapB: pair.comparison.lapB && { ...pair.comparison.lapB, sectorTimes: sectors(lapB.duration) },
    },
  };
}

function createPlaybackController(initial: Partial<SpectateSnapshot>): SpectateController {
  const listeners = new Set<() => void>();
  let snapshot: SpectateSnapshot = { ...snapshotAt(300), ...initial };
  const update = (next: Partial<SpectateSnapshot>) => { snapshot = { ...snapshot, ...next }; for (const listener of listeners) listener(); };
  return {
    getSnapshot: () => snapshot,
    getFrameSnapshot: () => snapshot,
    getPlaybackUpdate: () => ({ snapshot, frameAnchor: null, transition: null, selectedFrame: null }),
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    play: () => update({ playing: true }),
    pause: () => update({ playing: false }),
    scrub: (time) => update({ time }),
    seekDistance: () => {},
    seekFrame: () => {},
    setSpeed: (speed) => update({ speed }),
    setPositionLock: () => {},
    setActive: () => {},
    dispose: () => {},
    sample: () => ({ a: snapshot.a, b: snapshot.b }),
  };
}

function PlaybackStory({ pair, initial = {} }: { pair: ReplaySession; initial?: Partial<SpectateSnapshot> }) {
  const controller = useMemo(() => createPlaybackController(initial), [initial]);
  return <div className="flex w-full flex-col bg-app-bg"><SpectatePlayback controller={controller} pair={pair} /></div>;
}

const meta = {
  component: PlaybackStory,
  parameters: { layout: "fullscreen" },
  decorators: [(Story) => <QueryClientProvider client={queryClient}><LapReplayHostProvider><Story /></LapReplayHostProvider></QueryClientProvider>],
} satisfies Meta<typeof PlaybackStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const CompareWithSectors: Story = {
  args: { pair: withSectors(session(lapB)) },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Play/ }));
    await expect(canvas.getByRole("button", { name: /^Pause/ })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /^S1/ }));
    await expect(Number(canvas.getByRole<HTMLInputElement>("slider").value)).toBeCloseTo(lapA.duration * SECTOR_SHARES[0]!, 2);
  },
};

export const SingleLapWithoutSectors: Story = {
  args: { pair: session(null) },
};

export const Playing: Story = {
  args: { pair: withSectors(session(lapB)), initial: { playing: true, speed: 2 } },
};

export const AtLapStart: Story = {
  args: { pair: withSectors(session(lapB)), initial: { time: 0 } },
};

const NARROW: Story["decorators"] = [(Story) => <div style={{ width: 360 }}><Story /></div>];

export const NarrowShortSector: Story = {
  args: { pair: withSectors(session(lapB), [0.46, 0.08, 0.46]) },
  decorators: NARROW,
};

export const NarrowManySectors: Story = {
  args: { pair: withSectors(session(lapB), [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1]) },
  decorators: NARROW,
};
