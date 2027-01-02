import { act, answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { getLocale, locales, overwriteGetLocale } from "@raceiq/client-platform/runtime";
import { DEFAULT_SCREEN_STANDINGS_SETTINGS, SCREEN_STANDINGS_GAMES, ScreenStandingsEditLabelsSchema, ScreenStandingsEditRequestSchema, type ScreenStandingsEditStatus, type ScreenStandingsGame, type ScreenStandingsSettings, type ScreenStandingsStatus } from "@raceiq/shared/telemetry/live/screen-standings";
import { editLabels } from "../../ui/settings/screen-standings/edit-labels";
import { ScreenStandingsButton } from "../../ui/settings/screen-standings/ScreenStandingsButton";
import { ScreenStandingsControls } from "../../ui/settings/screen-standings/ScreenStandingsControls";
import { renderSettings, savedSettings } from "../support/settings-page";

afterEach(() => mock.restore());

const API = "/api/live/screen-standings";
const REGION = { x: 0.1, y: 0.2, width: 0.25, height: 0.18 };
const NEW_REGION = { x: 0.3, y: 0.4, width: 0.2, height: 0.15 };
const EDIT = `${API}/edit/box`;
/** Longer than the time between two questions about the edit. */
const NEXT_ANSWER = { timeout: 3_000 };

/** A save keeps the standings settings that were not sent, as on the server. */
function savedStandings(chosen: Partial<ScreenStandingsSettings>) {
  const { settings, routes } = savedSettings({ screenStandings: { ...DEFAULT_SCREEN_STANDINGS_SETTINGS, ...chosen } });
  return {
    settings,
    routes: {
      ...routes,
      "PUT /api/settings": ({ body }: { body: { screenStandings: Partial<ScreenStandingsSettings> } }) => {
        const standings = settings.screenStandings as ScreenStandingsSettings;
        settings.screenStandings = Object.fromEntries(SCREEN_STANDINGS_GAMES.map((game) => [game, { ...standings[game], ...body.screenStandings[game] }]));
        return { ok: true };
      },
    },
  };
}

function openControls(gameId: ScreenStandingsGame, status: Partial<ScreenStandingsStatus> | Response, chosen: Partial<ScreenStandingsSettings> = {}, routes: Parameters<typeof answerRequests>[0] = {}) {
  const saved = savedStandings(chosen);
  const calls = answerRequests({
    ...saved.routes,
    [`GET ${API}/status`]: () => status instanceof Response ? status : { state: "off", gameId, latest: null, ...status },
    ...routes,
  });
  const { user, unmount, queryClient } = renderSettings(<ScreenStandingsControls gameId={gameId} gameName="Test Game" />, saved.settings);
  return { user, unmount, queryClient, calls, saved, toggle: screen.getByRole("switch") as HTMLButtonElement };
}

/** Answers for one edit, whose state the test changes. */
function boardEdit() {
  const edit: { status: ScreenStandingsEditStatus } = { status: { state: "waiting" } };
  return {
    edit,
    routes: {
      [`POST ${API}/edit`]: () => ({ editId: "box" }),
      [`GET ${EDIT}`]: () => edit.status,
      [`DELETE ${EDIT}`]: () => {
        edit.status = { state: "cancelled" };
        return new Response(null, { status: 204 });
      },
    },
  };
}

const isOn = (toggle: HTMLElement) => toggle.getAttribute("aria-checked") === "true";
const isDisabled = (toggle: HTMLElement) => toggle.hasAttribute("disabled") || toggle.getAttribute("aria-disabled") === "true" || toggle.hasAttribute("data-disabled");

test("turning reading on without a board area stores the setting and then starts the edit", async () => {
  const { user, calls, toggle, saved } = openControls("fm-2023", {}, { "ac-evo": { enabled: true, region: REGION } }, boardEdit().routes);
  await waitFor(() => expect(calls.some(({ path }) => path === `${API}/status`)).toBe(true));
  expect(isOn(toggle)).toBe(false);
  expect(screen.queryByRole("button")).toBeNull();
  await user.click(toggle);
  await waitFor(() => expect(calls.filter(({ method }) => method !== "GET").map(({ method, path }) => `${method} ${path}`)).toEqual(["PUT /api/settings", `POST ${API}/edit`]));
  expect(saved.settings.screenStandings).toEqual({ "fm-2023": { enabled: true, region: null }, "ac-evo": { enabled: true, region: REGION } });
  const request = ScreenStandingsEditRequestSchema.parse(calls.find(({ path }) => path === `${API}/edit`)?.body);
  expect(request.gameId).toBe("fm-2023");
});

test("turning reading on with a saved board area starts no edit", async () => {
  const { user, calls, toggle } = openControls("fm-2023", {}, { "fm-2023": { enabled: false, region: REGION } }, boardEdit().routes);
  await user.click(toggle);
  await waitFor(() => expect(isOn(toggle)).toBe(true));
  await waitFor(() => expect(isDisabled(toggle)).toBe(false));
  expect(calls.some(({ path }) => path === `${API}/edit`)).toBe(false);
});

test("AC Evo lets the driver choose how others are named, and Forza does not", async () => {
  const on = { enabled: true, region: REGION };
  const { user, calls, unmount } = openControls("ac-evo", {}, { "ac-evo": on });
  const select = screen.getByRole("combobox") as HTMLSelectElement;
  expect(select.value).toBe("name");
  await user.selectOptions(select, "number");
  await waitFor(() => expect(calls.find(({ method }) => method === "PUT")?.body).toEqual({ screenStandings: { "ac-evo": { sayDriversBy: "number" } } }));
  unmount();
  openControls("fm-2023", {}, { "fm-2023": on });
  expect(screen.queryByRole("combobox")).toBeNull();
});

test("the switch sends only its own change, and the page keeps every saved board area", async () => {
  const chosen = { "fm-2023": { enabled: false, region: REGION }, "ac-evo": { enabled: true, region: NEW_REGION } };
  const { user, calls, toggle, queryClient } = openControls("fm-2023", {}, chosen, { "GET /api/settings": () => Response.json({}, { status: 500 }) });
  await user.click(toggle);
  await waitFor(() => expect(isOn(toggle)).toBe(true));
  expect(calls.find(({ method }) => method === "PUT")?.body).toEqual({ screenStandings: { "fm-2023": { enabled: true } } });
  expect(queryClient.getQueryData(queryKeys.settings)).toMatchObject({ screenStandings: { ...chosen, "fm-2023": { enabled: true, region: REGION } } });
});

/** Runs the slow polls by hand, so that the test does not wait for them. */
function slowPolls() {
  const polls: Array<() => void> = [];
  const start = globalThis.setInterval;
  const record = (poll: () => void, delay?: number) => {
    if (delay !== undefined && delay >= 10_000) polls.push(poll);
    return start(poll, delay);
  };
  spyOn(globalThis, "setInterval").mockImplementation(record as typeof setInterval);
  return polls;
}

test("with reading off, a screen that becomes readable enables the switch again", async () => {
  const polls = slowPolls();
  let state: ScreenStandingsStatus["state"] = "unsupported";
  const { toggle } = openControls("ac-evo", {}, {}, { [`GET ${API}/status`]: () => ({ state, gameId: "ac-evo", latest: null }) });
  await waitFor(() => expect(isDisabled(toggle)).toBe(true));
  state = "off";
  await waitFor(() => expect(polls).not.toHaveLength(0));
  act(() => polls.at(-1)!());
  await waitFor(() => expect(isDisabled(toggle)).toBe(false));
});

test("another device does not ask again after it was refused", async () => {
  const polls = slowPolls();
  const { toggle } = openControls("ac-evo", Response.json({}, { status: 403 }));
  await waitFor(() => expect(isDisabled(toggle)).toBe(true));
  expect(polls).toHaveLength(0);
});

test("a later failed status keeps the Live page button and its open dialog, and says so", async () => {
  let isDown = false;
  const saved = savedStandings({ "ac-evo": { enabled: true, region: REGION } });
  answerRequests({ ...saved.routes, [`GET ${API}/status`]: () => isDown ? Response.json({}, { status: 500 }) : { state: "waiting-for-race", gameId: "ac-evo", latest: null } });
  const { user } = renderSettings(<ScreenStandingsButton gameId="ac-evo" />, saved.settings);
  await user.click(await screen.findByRole("button"));
  await screen.findByRole("dialog");
  isDown = true;
  const error = await within(screen.getByRole("dialog")).findByRole("alert", undefined, NEXT_ANSWER);
  expect(error.textContent).toBe(m.settings_standings_status_error());
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByRole("button").getAttribute("aria-label")).toContain(m.settings_standings_status_error());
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
  const states = ["waiting-for-race", "practice", "reading", "unreadable", "unsupported", "capture-failed", "window-not-found"] as const;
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

test("the preview shows each accepted car with its gap, its penalty and whether it is in the pits", async () => {
  openControls("ac-evo", {
    state: "reading",
    latest: {
      gameId: "ac-evo", playerPosition: 4, playerPenalty: null, playerPitStops: null,
      cars: [
        { position: 12, name: "Test Lapped", side: "ahead", gapS: 16.6, didNotFinish: false, penalty: { kind: "time", seconds: 5 }, pitStops: null, offLap: true, inPit: true },
        { position: 5, name: null, side: "behind", gapS: null, didNotFinish: false, penalty: { kind: "distance", value: 0.009, unit: "mi" }, pitStops: null, offLap: null, inPit: null },
        { position: 6, name: "Test Retired", side: "behind", gapS: null, didNotFinish: true, penalty: null, pitStops: null, offLap: null, inPit: null },
      ],
    },
  }, { "ac-evo": { enabled: true, region: REGION } });
  const [, first, second, third] = within(await screen.findByRole("table")).getAllByRole("row");
  const cells = (row: HTMLElement | undefined) => within(row!).getAllByRole("cell").map(({ textContent }) => textContent);
  const lapped = cells(first);
  expect(lapped.slice(0, 2)).toEqual(["12", "Test Lapped"]);
  expect(lapped[2]).toContain("16.6");
  expect(lapped[3]).toContain("5.0");
  expect(lapped[4]).toBe(m.f1grid_pit_pitting());
  expect(cells(second)).toEqual(["5", "–", "–", "0.009 mi", "–"]);
  expect(cells(third)).toEqual(["6", "Test Retired", m.race_result_dnf(), "–", "–"]);
});

test("the Forza preview also shows the stops of each car", async () => {
  const car = { side: "ahead", gapS: 1.1, didNotFinish: false, penalty: null, offLap: null, inPit: null } as const;
  openControls("fm-2023", {
    state: "reading",
    latest: { gameId: "fm-2023", playerPosition: 7, playerPenalty: null, playerPitStops: 0, cars: [{ ...car, position: 6, name: "Test Stopped", pitStops: 1 }, { ...car, position: 5, name: "Test Unclear", pitStops: null }] },
  }, { "fm-2023": { enabled: true, region: REGION } });
  const table = within(await screen.findByRole("table"));
  expect(table.getAllByRole("columnheader").at(-1)!.textContent).toBe(m.race_plan_summary_stops());
  expect(table.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").at(-1)!.textContent)).toEqual(["1", "–"]);
});

test("the driver can cancel once the box is open, and the saved area stays", async () => {
  const { edit, routes } = boardEdit();
  const { user, calls, saved, toggle } = openControls("ac-evo", {}, { "ac-evo": { enabled: true, region: REGION } }, routes);
  const message = () => screen.getByRole("status").textContent;
  await user.click(await screen.findByRole("button"));
  await waitFor(() => expect(message()).toBe(m.settings_standings_edit_waiting()));
  expect([isDisabled(screen.getByRole("button")), isDisabled(toggle)]).toEqual([true, true]);
  edit.status = { state: "open" };
  await waitFor(() => expect(isDisabled(screen.getByRole("button"))).toBe(false), NEXT_ANSWER);
  expect(message()).toBe(m.settings_standings_edit_open({ game: "Test Game" }));
  await user.click(screen.getByRole("button"));
  await waitFor(() => expect(isDisabled(toggle)).toBe(false));
  expect(calls.filter(({ method }) => method === "DELETE").map(({ path }) => path)).toEqual([EDIT]);
  expect(saved.settings.screenStandings).toMatchObject({ "ac-evo": { enabled: true, region: REGION } });
});

test("a failed edit says why, and the driver can try again", async () => {
  const messages = new Set<string>();
  for (const problem of ["window-not-found", "capture-failed", "unsupported"] as const) {
    const { edit, routes } = boardEdit();
    edit.status = { state: "failed", problem };
    const { user, unmount } = openControls("fm-2023", { state: "waiting-for-race" }, { "fm-2023": { enabled: true, region: REGION } }, routes);
    await user.click(await screen.findByRole("button"));
    messages.add((await screen.findByRole("alert")).textContent!);
    expect(isDisabled(screen.getByRole("button"))).toBe(false);
    unmount();
    mock.restore();
  }
  expect(messages.size).toBe(3);
});

test("an edit that cannot be started shows an error until the next try works", async () => {
  let isDown = true;
  const { routes } = boardEdit();
  const { user } = openControls("fm-2023", {}, { "fm-2023": { enabled: true, region: null } }, {
    ...routes, [`POST ${API}/edit`]: () => isDown ? Response.json({}, { status: 500 }) : { editId: "box" },
  });
  await user.click(await screen.findByRole("button"));
  await screen.findByRole("alert");
  isDown = false;
  await user.click(screen.getByRole("button"));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test("closing the Live page dialog leaves the edit open, and the area saved in the game is kept", async () => {
  const { edit, routes } = boardEdit();
  const saved = savedStandings({ "ac-evo": { enabled: true, region: null } });
  const calls = answerRequests({ ...saved.routes, ...routes, [`GET ${API}/status`]: () => ({ state: "waiting-for-race", gameId: "ac-evo", latest: null }) });
  const { user } = renderSettings(<ScreenStandingsButton gameId="ac-evo" />, saved.settings);
  const trigger = await screen.findByRole("button");
  const needsArea = trigger.getAttribute("aria-label");
  await user.click(trigger);
  const dialog = within(await screen.findByRole("dialog"));
  edit.status = { state: "open" };
  await user.click(dialog.getByRole("button", { name: m.settings_standings_edit_window() }));
  await dialog.findByRole("button", { name: m.common_cancel() }, NEXT_ANSWER);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  saved.settings.screenStandings = { ...DEFAULT_SCREEN_STANDINGS_SETTINGS, "ac-evo": { enabled: true, region: NEW_REGION } };
  edit.status = { state: "saved" };
  await waitFor(() => expect(screen.getByRole("button").getAttribute("aria-label")).not.toBe(needsArea), NEXT_ANSWER);
  expect(calls.some(({ method }) => method === "DELETE")).toBe(false);
  await user.click(screen.getByRole("button"));
  await user.click(await screen.findByRole("switch"));
  await waitFor(() => expect(saved.settings.screenStandings).toMatchObject({ "ac-evo": { enabled: false, region: NEW_REGION } }));
});

test("the text for the box fits the desktop app in every language", () => {
  const current = getLocale();
  try {
    for (const locale of locales) {
      overwriteGetLocale(() => locale);
      for (const game of SCREEN_STANDINGS_GAMES) expect(ScreenStandingsEditLabelsSchema.safeParse(editLabels(game)).success).toBe(true);
    }
  } finally {
    overwriteGetLocale(() => current);
  }
});
