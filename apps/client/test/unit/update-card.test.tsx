import { act, answerRequests, controlLabels, render, screen, userEvent, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { updateStore, useUpdate, useUpdateCardOpen } from "@raceiq/client-platform/stores/update";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import type { VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import { UpdateCard } from "../../src/components/UpdateCard";
import { toggleUpdateCard, UpdateTile } from "../../src/components/UpdateTile";

const DISMISSED_KEY = "raceiq-dismissed-update";
const RELEASES = "https://github.com/SpeedHQ/RaceIQ/releases/latest";
const info: VersionInfo = {
  current: "1.0.0", latest: "2.0.0", updateAvailable: true, updatesDisabled: false, externalUpdateUrl: null, downloadUrl: null,
  newReleases: [], fullReleaseNotes: null, currentReleaseNotes: null, currentReleaseDate: null, checked: true, lastChecked: null,
  desktop: true, desktopRelease: { notes: "- Faster lap imports", date: "2026-01-02" },
};

function reset() {
  localStorage.removeItem(DISMISSED_KEY);
  updateStore.setState(() => ({ error: null, dismissedVersion: null, openedLive: null }));
  telemetryStore.setState((state) => ({ ...state, versionInfo: null, updateAvailable: null, updateProgress: null, isRaceOn: false, serverStatus: null }));
}

beforeEach(() => act(reset));
afterEach(() => {
  act(reset);
  mock.restore();
});

const offer = (version: Partial<VersionInfo> = {}) => act(() => telemetryStore.actions.setVersionInfo({ ...info, ...version }));
const drive = (isRaceOn: boolean) => act(() => telemetryStore.setState((state) => ({ ...state, isRaceOn })));

function Shell() {
  const update = useUpdate();
  const open = useUpdateCardOpen(update, false);
  return (
    <ControlLabelsProvider labels={controlLabels}>
      {update && <UpdateTile update={update} open={open} onToggle={() => toggleUpdateCard(update, open)} />}
      <UpdateCard update={update} open={open} />
    </ControlLabelsProvider>
  );
}

const card = () => screen.queryByRole("region", { name: /^Update/ });
const tile = () => screen.getByRole("button", { name: /v\d+\.0\.0/ });

function show(version?: Partial<VersionInfo>) {
  render(<Shell />);
  offer(version);
  return userEvent.setup();
}

test("a new version opens the card by itself without taking focus", () => {
  show();
  expect(card()).not.toBeNull();
  expect(document.activeElement).toBe(document.body);
  expect(screen.getByText(m.updates_restart_notice())).toBeDefined();
});

test("a closed card stays closed for that version, and the next version opens it again", async () => {
  const user = show();
  await user.click(screen.getByRole("button", { name: m.update_later() }));
  expect(card()).toBeNull();
  expect(document.activeElement).toBe(tile());
  expect(localStorage.getItem(DISMISSED_KEY)).toBe('"2.0.0"');
  offer();
  expect(card()).toBeNull();
  offer({ latest: "3.0.0" });
  expect(card()).not.toBeNull();
});

test("the tile opens the closed card, and Escape closes it and returns to the tile", async () => {
  const user = show();
  await user.click(screen.getByRole("button", { name: m.common_close() }));
  await user.click(tile());
  expect(card()).not.toBeNull();
  expect(document.activeElement).toBe(card());
  await user.keyboard("{Escape}");
  expect(card()).toBeNull();
  expect(document.activeElement).toBe(tile());
});

test("during a session only the tile shows, and the opened card holds the install and says why", async () => {
  drive(true);
  const user = show();
  expect(card()).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("");
  await user.click(tile());
  expect((screen.getByRole("button", { name: m.label_install_update() }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(m.updates_after_session({ version: "2.0.0" }))).toBeDefined();
});

test("an open card gives way when a session starts and comes back after it", () => {
  show();
  drive(true);
  expect(card()).toBeNull();
  drive(false);
  expect(card()).not.toBeNull();
});

test("a failed install shows the reason on the card and can be retried", async () => {
  let attempts = 0;
  answerRequests({ "POST /api/update/apply": () => (++attempts === 1 ? Response.json({ error: "Not published yet" }, { status: 500 }) : { ok: true }) });
  const user = show();
  await user.click(screen.getByRole("button", { name: m.label_install_update() }));
  const retry = await screen.findByRole("button", { name: m.label_retry() });
  expect(within(card()!).getByText("Not published yet")).toBeDefined();
  await user.click(retry);
  expect(attempts).toBe(2);
  expect(screen.queryByRole("button", { name: m.label_retry() })).toBeNull();
  act(() => telemetryStore.actions.setUpdateProgress({ stage: "downloading", percent: 45 }));
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("45");
  expect(tile().getAttribute("aria-label")).toContain("45%");
});

test("release notes open in a dialog, and closing it returns to the button", async () => {
  const user = show();
  expect(screen.queryByText("Faster lap imports")).toBeNull();
  const button = screen.getByRole("button", { name: m.updates_release_notes() });
  await user.click(button);
  const dialog = await screen.findByRole("dialog", { name: `${m.updates_release_notes()} v2.0.0` });
  expect(within(dialog).getByText("Faster lap imports")).toBeDefined();
  expect(within(dialog).getByRole("button", { name: m.label_install_update() })).toBeDefined();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(card()).not.toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(button));
});

test("Later in the release notes closes the card too", async () => {
  const user = show();
  await user.click(screen.getByRole("button", { name: m.updates_release_notes() }));
  await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: m.update_later() }));
  await waitFor(() => expect(card()).toBeNull());
  expect(updateStore.get().dismissedVersion).toBe("2.0.0");
});

test("a copy that cannot install itself links to the download", () => {
  show({ desktop: false, updatesDisabled: true, externalUpdateUrl: RELEASES });
  expect(within(card()!).getByText(m.label_download()).closest("a")?.getAttribute("href")).toBe(RELEASES);
  expect(screen.queryByRole("button", { name: m.label_install_update() })).toBeNull();
});
