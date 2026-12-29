import { act, answerRequests, screen, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { UpdatesSection } from "../../ui/settings/UpdatesSection";
import { renderSettings } from "../support/settings-page";

const RELEASES = "https://github.com/SpeedHQ/RaceIQ/releases/latest";
const upToDate = {
  current: "1.0.0", latest: null as string | null, updateAvailable: false, updatesDisabled: false, externalUpdateUrl: null as string | null, downloadUrl: null,
  newReleases: [], fullReleaseNotes: null, currentReleaseNotes: null, currentReleaseDate: null, checked: true, lastChecked: "2026-01-01T00:00:00.000Z",
};

afterEach(() => {
  act(() => {
    telemetryStore.actions.setVersionInfo(null as never);
    telemetryStore.actions.setUpdateProgress(null);
    telemetryStore.setState((state) => ({ ...state, isRaceOn: false }));
  });
  mock.restore();
});

async function check(version: object) {
  const calls = answerRequests({ "POST /api/update/check": () => ({ ok: true }), "GET /api/version": () => version });
  const { user } = renderSettings(<UpdatesSection />);
  await user.click(screen.getByRole("button", { name: "Check for Updates" }));
  await screen.findByText("1.0.0");
  return { user, calls };
}

test("a check without a newer release says so", async () => {
  await check(upToDate);
  expect(screen.getByText("You're on the latest version.")).toBeDefined();
});

test("a server that cannot install updates links to the release instead", async () => {
  const { calls } = await check({ ...upToDate, latest: "99.0.0", updateAvailable: true, updatesDisabled: true, externalUpdateUrl: RELEASES });
  expect(screen.getByText(m.label_download()).closest("a")?.getAttribute("href")).toBe(RELEASES);
  expect(screen.queryByRole("button", { name: "Install Update" })).toBeNull();
  expect(calls.some(({ path }) => path === "/api/update/apply")).toBe(false);
});

test("a managed server without a release link explains who updates it", async () => {
  await check({ ...upToDate, latest: "99.0.0", updateAvailable: true, updatesDisabled: true });
  expect(screen.getByText(m.updates_docker_managed())).toBeDefined();
  expect(screen.queryByRole("link")).toBeNull();
});

test("a server that installs updates offers the button", async () => {
  const { user, calls } = await check({ ...upToDate, latest: "99.0.0", updateAvailable: true });
  await user.click(screen.getByRole("button", { name: "Install Update" }));
  expect(calls.some(({ method, path }) => method === "POST" && path === "/api/update/apply")).toBe(true);
});

test("the install waits while a session is live", async () => {
  await check({ ...upToDate, latest: "99.0.0", updateAvailable: true });
  act(() => telemetryStore.setState((state) => ({ ...state, isRaceOn: true })));
  expect((screen.getByRole("button", { name: "Install Update" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(m.updates_after_session({ version: "99.0.0" }))).toBeDefined();
});

test("release notes open in a dialog instead of on the page", async () => {
  const { user } = await check({ ...upToDate, latest: "99.0.0", updateAvailable: true, newReleases: [{ version: "99.0.0", notes: "- Faster lap imports", date: "2026-01-02" }] });
  expect(screen.queryByText("Faster lap imports")).toBeNull();
  await user.click(screen.getByRole("button", { name: m.updates_release_notes() }));
  expect(within(await screen.findByRole("dialog")).getByText("Faster lap imports")).toBeDefined();
});
