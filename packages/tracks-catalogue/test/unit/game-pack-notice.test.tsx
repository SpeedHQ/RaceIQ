import { act, controlLabels, renderWithQueries, screen, testQueryClient } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { uiStore } from "@raceiq/client-platform/stores/ui";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import type { GamePackStatus, VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import { GamePackNotice } from "../../ui/GamePackNotice";
import "../support/tracks-page";

const show = (status: Partial<GamePackStatus>) => act(() => telemetryStore.actions.setVersionInfo({
  packs: [{ gameId: "ac-evo", state: "ready", progress: null, error: null, usingOlderVersion: false, ...status }],
} as unknown as VersionInfo));
const open = () => renderWithQueries(<ControlLabelsProvider labels={controlLabels}><GamePackNotice gameId="ac-evo" /></ControlLabelsProvider>, testQueryClient());

afterEach(() => {
  act(() => telemetryStore.actions.setVersionInfo(null as never));
  uiStore.actions.closeSettings();
});

test("missing files are explained until the download is ready", async () => {
  show({ state: "downloading", progress: { receivedBytes: 1, totalBytes: 2 } });
  open();
  expect(screen.getByRole("status").textContent).toBe("Track maps and car images for Assetto Corsa Evo are downloading.");
  expect(screen.queryByRole("button")).toBeNull();
  show({ state: "ready" });
  expect(screen.queryByRole("status")).toBeNull();
});

test("a failed download leads to Updates", async () => {
  show({ state: "failed", error: "network" });
  const { user } = open();
  await user.click(screen.getByRole("button", { name: "Open Updates" }));
  expect(uiStore.get()).toMatchObject({ settingsOpen: true, settingsSection: "updates" });
});

test("nothing is said while an older version is in use, or for a hidden game", () => {
  show({ state: "failed", error: "network", usingOlderVersion: true });
  open();
  expect(screen.queryByRole("status")).toBeNull();
  show({ gameId: "lmu", state: "queued" });
  expect(screen.queryByRole("status")).toBeNull();
});
