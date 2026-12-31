import { answerRequests, fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { DEFAULT_SCREEN_STANDINGS_SETTINGS, type ScreenStandingsGame, type ScreenStandingsSettings, type ScreenStandingsStatus } from "@raceiq/shared/telemetry/live/screen-standings";
import { defaultScreenStandingsRegion } from "@raceiq/shared/telemetry/live/screen-standings-layouts";
import { ScreenStandingsControls } from "../../ui/settings/screen-standings/ScreenStandingsControls";
import { renderSettings, savedSettings } from "../support/settings-page";

afterEach(() => mock.restore());

const API = "/api/live/screen-standings";
const REGION = { x: 0.1, y: 0.2, width: 0.25, height: 0.18 };

function openControls(gameId: ScreenStandingsGame, status: Partial<ScreenStandingsStatus> | Response, chosen: Partial<ScreenStandingsSettings> = {}, routes: Parameters<typeof answerRequests>[0] = {}) {
  const saved = savedSettings({ screenStandings: { ...DEFAULT_SCREEN_STANDINGS_SETTINGS, ...chosen } });
  const calls = answerRequests({
    ...saved.routes,
    [`GET ${API}/status`]: () => status instanceof Response ? status : { state: "off", gameId, latest: null, ...status },
    ...routes,
  });
  const { user, unmount } = renderSettings(<ScreenStandingsControls gameId={gameId} gameName="Test Game" />, saved.settings);
  return { user, unmount, calls, saved, toggle: screen.getByRole("switch") as HTMLButtonElement };
}

const isOn = (toggle: HTMLElement) => toggle.getAttribute("aria-checked") === "true";
const isDisabled = (toggle: HTMLElement) => toggle.hasAttribute("disabled") || toggle.getAttribute("aria-disabled") === "true" || toggle.hasAttribute("data-disabled");

test("reading is off until the driver turns it on, and then asks for the board area", async () => {
  const { user, calls, toggle, saved } = openControls("fm-2023", {}, { "ac-evo": { enabled: true, region: REGION } });
  await waitFor(() => expect(calls.some(({ path }) => path === `${API}/status`)).toBe(true));
  expect(isOn(toggle)).toBe(false);
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(toggle);
  expect(await screen.findByRole("dialog")).toBeDefined();
  expect(saved.settings.screenStandings).toEqual({ "fm-2023": { enabled: true, region: null }, "ac-evo": { enabled: true, region: REGION } });
  expect(calls.find(({ path }) => path === `${API}/snapshot`)?.body).toEqual({ gameId: "fm-2023" });
});

test("a PC that cannot read the screen, or another device, disables the switch and says why", async () => {
  for (const status of [{ state: "unsupported" } as const, Response.json({ error: "Only available on this PC" }, { status: 403 })]) {
    const { toggle, unmount } = openControls("ac-evo", status);
    await waitFor(() => expect(isDisabled(toggle)).toBe(true));
    await waitFor(() => expect(screen.getByRole("status").textContent).not.toBe(""));
    unmount();
    mock.restore();
  }
});

test("every state has its own message", async () => {
  const messages = new Set<string>();
  const states = ["waiting-for-race", "reading", "unreadable", "unsupported", "capture-failed", "window-not-found"] as const;
  for (const state of states) {
    const { unmount } = openControls("fm-2023", { state }, { "fm-2023": { enabled: true, region: REGION } });
    await waitFor(() => expect(screen.getByRole("status").textContent).not.toBe(""));
    messages.add(screen.getByRole("status").textContent!);
    unmount();
    mock.restore();
  }
  expect(messages.size).toBe(states.length);
});

test("a race in the other game shows as waiting, without that game's problems", async () => {
  const own = openControls("fm-2023", { state: "waiting-for-race", gameId: "fm-2023" }, { "fm-2023": { enabled: true, region: REGION } });
  await waitFor(() => expect(screen.getByRole("status").textContent).not.toBe(""));
  const waiting = screen.getByRole("status").textContent;
  own.unmount();
  mock.restore();
  openControls("fm-2023", { state: "unreadable", gameId: "ac-evo" }, { "fm-2023": { enabled: true, region: REGION } });
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe(waiting));
});

test("the preview shows each accepted car with its gap and penalty", async () => {
  openControls("ac-evo", {
    state: "reading",
    latest: {
      gameId: "ac-evo", playerPosition: 4, playerPenalty: null,
      cars: [
        { position: 12, name: "Test Lapped", side: "ahead", gapS: 16.6, penalty: { kind: "time", seconds: 5 }, offLap: true },
        { position: 5, name: null, side: "behind", gapS: null, penalty: { kind: "distance", value: 0.009, unit: "mi" }, offLap: null },
      ],
    },
  }, { "ac-evo": { enabled: true, region: REGION } });
  const [, first, second] = within(await screen.findByRole("table")).getAllByRole("row");
  const cells = (row: HTMLElement | undefined) => within(row!).getAllByRole("cell").map(({ textContent }) => textContent);
  const lapped = cells(first);
  expect(lapped.slice(0, 2)).toEqual(["12", "Test Lapped"]);
  expect(lapped[2]).toContain("16.6");
  expect(lapped[3]).toContain("5.0");
  expect(cells(second)).toEqual(["5", "–", "–", "0.009 mi"]);
});

test("the dialog offers another try when no snapshot arrives", async () => {
  spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(new DOMException("No answer", "TimeoutError")));
  const { user, calls } = openControls("ac-evo", {}, { "ac-evo": { enabled: true, region: null } }, { [`POST ${API}/snapshot`]: () => ({ requestId: "first" }) });
  await user.click(await screen.findByRole("button"));
  const dialog = within(await screen.findByRole("dialog"));
  const alert = within(await dialog.findByRole("alert"));
  await user.click(alert.getByRole("button"));
  await waitFor(() => expect(calls.filter(({ path }) => path === `${API}/snapshot`)).toHaveLength(2));
});

test("the tested area is the one that is saved, and typed numbers stay inside the image", async () => {
  spyOn(URL, "createObjectURL").mockReturnValue("blob:snapshot");
  spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const { user, calls, saved } = openControls("fm-2023", {}, { "fm-2023": { enabled: true, region: null } }, {
    [`POST ${API}/snapshot`]: () => ({ requestId: "shot" }),
    [`GET ${API}/snapshot/shot`]: () => new Response("png"),
    [`POST ${API}/snapshot/shot/test`]: () => ({ testId: "try" }),
    [`GET ${API}/tests/try`]: () => ({ version: 1, gameId: "fm-2023", sequence: 0, capturedAgoMs: 0, rows: [] }),
  });
  await user.click(await screen.findByRole("button"));
  const dialog = within(await screen.findByRole("dialog"));
  const image = await dialog.findByRole("img");
  Object.defineProperties(image, { naturalWidth: { value: 1920 }, naturalHeight: { value: 1080 } });
  fireEvent.load(image);
  const [left, top] = await dialog.findAllByRole("textbox") as HTMLInputElement[];
  const initial = defaultScreenStandingsRegion("fm-2023");
  expect([left!.value, top!.value]).toEqual([String(Math.round(initial.x * 1920)), String(Math.round(initial.y * 1080))]);
  await user.clear(left!);
  await user.type(left!, "9999{Enter}");
  expect(left!.value).toBe(String(1920 - 476));
  await user.click(dialog.getByRole("button", { name: "Test" }));
  await waitFor(() => expect(calls.some(({ path }) => path === `${API}/tests/try`)).toBe(true));
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const tested = calls.find(({ path }) => path === `${API}/snapshot/shot/test`)?.body as { region: unknown };
  expect((saved.settings.screenStandings as ScreenStandingsSettings)["fm-2023"]).toEqual({ enabled: true, region: tested.region } as never);
});
