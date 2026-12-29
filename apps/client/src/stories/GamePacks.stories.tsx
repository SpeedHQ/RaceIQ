import { useLayoutEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, waitFor } from "storybook/test";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { GamePackList } from "@raceiq/settings/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import type { GamePackStatus, VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import { GamePackNotice } from "@raceiq/tracks-catalogue/ui";
import type { LogbookCar } from "../components/logbook/cars";
import { CarPhoto } from "../components/logbook/parts";
import { GameStoryScope } from "./GameStoryScope";

const version: VersionInfo = {
  current: "1.0.0", latest: null, updateAvailable: false, updatesDisabled: false, externalUpdateUrl: null, newReleases: [], fullReleaseNotes: null,
  currentReleaseNotes: null, currentReleaseDate: null, lastChecked: null, checked: true, desktop: false, desktopRelease: null, packs: [],
};
const pack = (gameId: GameId, state: GamePackStatus["state"], extra: Partial<GamePackStatus> = {}): GamePackStatus => ({ gameId, state, progress: null, error: null, usingOlderVersion: false, ...extra });

const CAR: LogbookCar = { id: "1", name: "Fixture car", title: "Fixture car", shelfName: "Fixture car", group: "Fixtures", imageUrl: "data:image/png;base64,broken" };

const SURFACES = {
  list: <GamePackList />,
  notice: <GamePackNotice gameId="lmu" />,
  "car image": (
    <div>
      <CarPhoto car={CAR} className="h-24 w-40" />
      <p>Fixture car</p>
    </div>
  ),
};
type Surface = keyof typeof SURFACES;

function GamePacksStory({ surface, packs }: { surface: Surface; packs: GamePackStatus[] }) {
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const previous = telemetryStore.get().versionInfo;
    telemetryStore.actions.setVersionInfo({ ...version, packs });
    setReady(true);
    return () => telemetryStore.setState((state) => ({ ...state, versionInfo: previous }));
  }, [packs]);
  if (!ready) return null;
  return (
    <GameStoryScope gameId="lmu">
      <main className="max-w-xl bg-app-bg p-6 text-app-text">
        {SURFACES[surface]}
      </main>
    </GameStoryScope>
  );
}

const meta = { component: GamePacksStory, args: { surface: "list", packs: [] } } satisfies Meta<typeof GamePacksStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const EveryState: Story = {
  args: { packs: [pack("fm-2023", "queued"), pack("lmu", "downloading", { progress: { receivedBytes: 42, totalBytes: 100 } }), pack("iracing", "ready"), pack("ams2", "failed", { error: "network" })] },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("progressbar", { name: "Download progress for Le Mans Ultimate" })).toHaveAttribute("aria-valuenow", "42");
    await expect(canvas.getAllByRole("listitem")).toHaveLength(4);
  },
};

export const FailureReasons: Story = {
  args: { packs: [pack("fm-2023", "failed", { error: "network" }), pack("lmu", "failed", { error: "not-found" }), pack("iracing", "failed", { error: "invalid-archive" }), pack("ams2", "failed", { error: "disk" })] },
};

export const OlderVersionInUse: Story = {
  args: { packs: [pack("lmu", "downloading", { progress: { receivedBytes: 10, totalBytes: 100 }, usingOlderVersion: true }), pack("acc", "failed", { error: "network", usingOlderVersion: true })] },
};

export const BundledBuild: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("list")).toBeNull();
  },
};

export const NoticeWhileDownloading: Story = {
  args: { surface: "notice", packs: [pack("lmu", "downloading", { progress: { receivedBytes: 1, totalBytes: 2 } })] },
};

export const NoticeAfterFailure: Story = {
  args: { surface: "notice", packs: [pack("lmu", "failed", { error: "network" })] },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Open Updates" })).toBeEnabled();
  },
};

export const MissingCarImage: Story = {
  args: { surface: "car image", packs: [pack("lmu", "downloading", { progress: { receivedBytes: 1, totalBytes: 2 } })] },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByText("Fixture car")).toBeVisible();
    await waitFor(() => expect(canvasElement.querySelector("img")).toBeNull());
  },
};
