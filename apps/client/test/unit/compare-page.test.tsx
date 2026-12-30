import { act, fireEvent, screen, testQueryClient, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { decodeAlignedLapSet, encodeAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { chartIn, chartsOnPage } from "../support/chart-double";
import { compareLap, compareRoutes, openCompare } from "../support/compare-page";
import { drawnTexts, drawnTurns, withLayoutWidth, withoutGraphics } from "../support/replay-lap";

const PAIR = { track: "2", carA: "1", carB: "1", lapA: 7, lapB: 8 };
const FOCUS = { ...PAIR, view: "compare" as const };
const LAP_7 = "Lap 7 — 1:27.000 — Mine · #7";
const LAP_8 = "Lap 8 — 1:28.000 — Mine · #8";
const lapPill = (name: "Lap A" | "Lap B") => screen.getByRole("button", { name: new RegExp(`^${name}`) });
/** The lap a pill of the Focus View names, such as "Lap 7 · 1:27.000". */
const shownLap = (name: "Lap A" | "Lap B") => /Lap \d+ · [\d:.]+/.exec(lapPill(name).getAttribute("aria-label")!)?.[0] ?? null;
const channels = () => screen.findByTestId("compare-telemetry-channels");
const shownRanges = () => new Set(chartsOnPage().map((chart) => chart.range && `${chart.range.min}-${chart.range.max}`));

type Page = Awaited<ReturnType<typeof openCompare>>;
const comparedPairs = ({ calls }: Page) => calls.filter((call) => call.path.endsWith("/aligned-telemetry") && call.body.step === 1).map((call) => call.body.ids);
async function pickLap({ user }: Page, name: "Lap A" | "Lap B", label: string) {
  await user.click(lapPill(name));
  await user.click(await screen.findByRole("combobox", { name }));
  await user.click(await screen.findByRole("option", { name: label }));
}
const search = (page: Page) => new URL(page.address(), "http://localhost").searchParams;

beforeEach(() => {
  localStorage.clear();
  drawnTexts();
  withoutGraphics();
  withLayoutWidth(1600);
});
afterEach(() => mock.restore());

test("a comparison says it is loading, then shows the time delta, both maps and the channels of both laps", async () => {
  const laps = [compareLap(7), compareLap(8)];
  const routes = compareRoutes(laps);
  const answer = routes["POST /api/laps/aligned-telemetry"] as (call: unknown) => unknown;
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await openCompare(FOCUS, { laps, routes: { ...routes, "POST /api/laps/aligned-telemetry": async (call: unknown) => { await held; return answer(call); } } });
  expect(await screen.findByRole("status", { name: "Loading comparison data..." })).toBeDefined();
  expect(screen.queryByText("Time Delta")).toBeNull();
  release();
  expect(await screen.findByText("Time Delta")).toBeDefined();
  expect(screen.queryByRole("status", { name: "Loading comparison data..." })).toBeNull();
  const focusView = within(screen.getByRole("tabpanel", { name: "Focus View" }));
  expect(focusView.getByText("Zoomed")).toBeDefined();
  await channels();
  const delta = chartIn(screen.getByTestId("compare-time-delta"));
  expect(delta.options.series.map(({ label }) => label)).toEqual(["Distance (m)", "Gaining", "Losing"]);
});

test("the maps still draw both cars when the track boundaries cannot be loaded", async () => {
  const laps = [compareLap(7), compareLap(8)];
  const { calls } = await openCompare({ ...FOCUS, cursor: 37 }, { laps, routes: { ...compareRoutes(laps), "GET /api/track-boundaries/2": () => Response.json({ error: "Seeded failure" }, { status: 500 }) } });
  await channels();
  await waitFor(() => expect(calls.some((call) => call.path === "/api/track-boundaries/2")).toBe(true));
  drawnTexts();
  act(() => chartsOnPage()[0]!.hover(41));
  await waitFor(() => expect(drawnTexts()).toContain("41"));
  expect(screen.queryByText("Something went wrong!")).toBeNull();
});

test("the same lap twice asks for another one, and swapped laps are compared in the new order", async () => {
  const page = await openCompare(FOCUS);
  await channels();
  expect(comparedPairs(page)).toEqual([[7, 8]]);
  await pickLap(page, "Lap A", LAP_8);
  expect(await screen.findByText("Select two different laps to compare")).toBeDefined();
  expect(screen.queryByTestId("compare-time-delta")).toBeNull();
  await pickLap(page, "Lap B", LAP_7);
  await channels();
  expect(comparedPairs(page)).toEqual([[7, 8], [8, 7]]);
  expect([search(page).get("lapA"), search(page).get("lapB")]).toEqual(["8", "7"]);
  expect([shownLap("Lap A"), shownLap("Lap B")]).toEqual(["Lap 8 · 1:28.000", "Lap 7 · 1:27.000"]);
});

test("the lap list tells laps with the same number and time apart", async () => {
  const laps = [7, 8, 9].map((id) => compareLap(id, { lapNumber: 1, lapTime: 90 }));
  const page = await openCompare(FOCUS, { laps });
  await channels();
  await page.user.click(lapPill("Lap B"));
  await page.user.click(await screen.findByRole("combobox", { name: "Lap B" }));
  const names = (await screen.findAllByRole("option")).map((option) => option.textContent);
  expect(new Set(names).size).toBe(3);
});

test("the zoomed map turns with the car only while its switch is on", async () => {
  const { user } = await openCompare({ ...FOCUS, cursor: 37 });
  await channels();
  const movedTo = async (meter: number) => {
    drawnTurns();
    drawnTexts();
    act(() => chartsOnPage()[0]!.hover(meter));
    await waitFor(() => expect(drawnTexts()).toContain(String(meter)));
    return drawnTurns();
  };
  expect(await movedTo(41)).toBe(0);
  await user.click(screen.getByRole("switch", { name: "Fixed View" }));
  expect(screen.getByRole("switch", { name: "Follow View" }).getAttribute("aria-checked")).toBe("true");
  expect(await movedTo(42)).toBeGreaterThan(0);
  await user.click(screen.getByRole("switch", { name: "Follow View" }));
  expect(screen.getByRole("switch", { name: "Fixed View" }).getAttribute("aria-checked")).toBe("false");
  expect(await movedTo(43)).toBe(0);
});

test("the map width set with the keyboard and an open AI panel are still there on the next visit", async () => {
  const first = await openCompare(FOCUS);
  await channels();
  const separator = () => screen.getByRole("separator", { name: "Resize track map" });
  const width = () => Number(separator().getAttribute("aria-valuenow"));
  await waitFor(() => expect(Number(separator().getAttribute("aria-valuemax"))).toBeGreaterThan(1000));
  const before = width();
  act(() => separator().focus());
  await first.user.keyboard("{ArrowRight}");
  expect(width()).toBe(before + 16);
  expect(screen.queryByRole("region", { name: "AI chat" })).toBeNull();
  await first.user.click(screen.getByRole("button", { name: "AI chat" }));
  expect(screen.getByRole("region", { name: "AI chat" })).toBeDefined();
  first.unmount();
  mock.restore();
  withoutGraphics();
  withLayoutWidth(1600);

  await openCompare(FOCUS);
  await channels();
  await waitFor(() => expect(width()).toBe(before + 16));
  expect(screen.getByRole("region", { name: "AI chat" })).toBeDefined();
});

test("a failed comparison shows the error without charts, and the next visit loads it", async () => {
  const laps = [compareLap(7), compareLap(8)];
  const failed = await openCompare(FOCUS, { laps, routes: { ...compareRoutes(laps), "POST /api/laps/aligned-telemetry": () => Response.json({ error: "Seeded failure" }, { status: 503 }) } });
  expect(await screen.findByText("Failed to load comparison data")).toBeDefined();
  expect(chartsOnPage()).toEqual([]);
  expect(screen.queryByTestId("compare-time-delta")).toBeNull();
  failed.unmount();
  mock.restore();
  withoutGraphics();

  await openCompare(FOCUS);
  await channels();
  expect(screen.queryByText("Failed to load comparison data")).toBeNull();
});

test("a linked cursor is back on the map after a return with cached data, and another lap clears it", async () => {
  const queryClient = testQueryClient();
  const first = await openCompare({ ...FOCUS, cursor: 37 }, { queryClient });
  await channels();
  await waitFor(() => expect(drawnTexts()).toContain("37"));
  first.unmount();
  mock.restore();
  withoutGraphics();
  drawnTexts();

  const laps = [compareLap(7), compareLap(8), compareLap(9)];
  queryClient.setQueryData(["laps", "acc"], laps);
  const page = await openCompare({ ...FOCUS, cursor: 37 }, { queryClient, laps });
  await channels();
  await waitFor(() => expect(drawnTexts()).toContain("37"));
  expect(comparedPairs(page)).toEqual([]);
  expect(search(page).get("cursor")).toBe("37");

  await pickLap(page, "Lap B", "Lap 9 — 1:29.000 — Mine · #9");
  await waitFor(() => expect(search(page).get("lapB")).toBe("9"));
  await channels();
  expect(search(page).get("cursor")).toBeNull();
});

test("pointing at one chart moves the cars on the map to that place, and every chart shares the pointer", async () => {
  await openCompare(FOCUS);
  await channels();
  drawnTexts();
  act(() => chartsOnPage()[0]!.hover(41));
  await waitFor(() => expect(drawnTexts()).toContain("41"));
  expect(new Set(chartsOnPage().map((chart) => chart.options.cursor!.sync!.key)).size).toBe(1);
});

test("moving the chart cursor or the replay position does not render the page again", async () => {
  let renders = 0;
  const { user } = await openCompare(FOCUS, { onRender: () => { renders += 1; } });
  await channels();
  expect(renders).toBeGreaterThan(0);
  drawnTexts();
  renders = 0;
  for (const meter of [41, 42, 43]) act(() => chartsOnPage()[0]!.hover(meter));
  expect(renders).toBe(0);
  await waitFor(() => expect(drawnTexts()).toContain("43"));

  await user.click(screen.getByRole("tab", { name: "Spectate" }));
  const position = await screen.findByRole<HTMLInputElement>("slider", { name: "Replay position" });
  renders = 0;
  fireEvent.change(position, { target: { value: "1.2" } });
  expect(renders).toBe(0);
  await waitFor(() => expect(Number(position.value)).toBeCloseTo(1.2, 1));
});

test("a link with only two laps fills in their track and cars and compares them", async () => {
  const page = await openCompare({ lapA: 7, lapB: 8, view: "compare" });
  await channels();
  expect([shownLap("Lap A"), shownLap("Lap B")]).toEqual(["Lap 7 · 1:27.000", "Lap 8 · 1:28.000"]);
  expect([search(page).get("lapA"), search(page).get("lapB")]).toEqual(["7", "8"]);
  expect(comparedPairs(page)).toEqual([[7, 8]]);
});

test("straights without a name of their own are numbered in the segment table", async () => {
  const laps = [compareLap(7), compareLap(8)];
  const segments = [["straight", ""], ["corner", "Hairpin"], ["straight", "Kemmel"], ["straight", "S?"]].map(([type, name], index) => ({ type, name, startFrac: index / 4, endFrac: (index + 1) / 4 }));
  await openCompare(FOCUS, { laps, routes: { ...compareRoutes(laps), "GET /api/track-sectors/2": { segments } } });
  await channels();
  const row = await screen.findByRole("cell", { name: "Hairpin" });
  const names = within(row.closest("tbody")!).getAllByRole("row").map((segment) => segment.firstElementChild!.textContent);
  expect(names).toEqual(["S1", "Hairpin", "Kemmel", "S3"]);
});

/** The two laps' answer with some channels replaced, one value per meter. */
function withChannels(laps: LapMeta[], channels: (lapId: number) => Partial<Record<"brake" | "latG" | "longG" | "elapsedTimeS", (meter: number) => number>>) {
  const routes = compareRoutes(laps);
  const answer = routes["POST /api/laps/aligned-telemetry"] as (call: unknown) => EncodedAlignedLapSet;
  return {
    ...routes,
    "GET /api/tracks/2/corners": [{ index: 0, label: "Hairpin", distanceStart: 0.1, distanceEnd: 0.4 }, { index: 1, label: "Chicane", distanceStart: 0.5, distanceEnd: 0.9 }],
    "POST /api/laps/aligned-telemetry": (call: unknown) => {
      const set = decodeAlignedLapSet(answer(call));
      return encodeAlignedLapSet({ ...set, laps: set.laps.map((lap) => ({
        ...lap, ...Object.fromEntries(Object.entries(channels(lap.lapId)).map(([name, value]) => [name, set.distanceMeters.map(value)])),
      })) });
    },
  };
}
const mapMode = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name: new RegExp(`^${name}`) });

test("a link without a view opens the Summary: the gap, both laps, the sectors, the corners that decided it and the lap totals", async () => {
  const laps = [compareLap(7, { sectorTimes: [28.5, 29, 29.5] }), compareLap(8, { sectorTimes: [28, 30, 30] })];
  const page = await openCompare(PAIR, { laps, routes: withChannels(laps, (id) => ({
    elapsedTimeS: (meter) => meter / 60 + (id === 7 ? (meter < 30 ? 0 : meter < 40 ? (meter - 30) / 20 : meter < 70 ? 0.5 : meter < 100 ? 0.5 - (meter - 70) / 20 : -1) : 0),
  })) });
  expect(await screen.findByText("Lap A is faster by")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Overview" })).toBeNull();
  const summary = within(screen.getByRole("tabpanel", { name: "Summary" }));
  await waitFor(() => expect(summary.getByTestId("compare-summary-gap").textContent).toContain("Lap A gained most at Chicane. Lap A lost most at Hairpin."));
  expect(summary.getByTestId("compare-summary-gap").textContent).toContain("1.000 s");
  expect([shownLap("Lap A"), shownLap("Lap B")]).toEqual(["Lap 7 · 1:27.000", "Lap 8 · 1:28.000"]);
  const sectors = within(summary.getByRole("list", { name: "Sectors" })).getAllByRole("listitem").map((sector) => sector.textContent);
  expect(sectors.map((text) => /[+−]\d\.\d{3}/.exec(text!)?.[0])).toEqual(["+0.500", "−1.000", "−0.500"]);
  for (const name of ["How the gap built", "Speed over the lap", "Where the time went", "Biggest loss: Hairpin", "Lap totals"]) expect(summary.getByRole("heading", { name })).toBeDefined();
  expect(summary.getByText("Line similarity")).toBeDefined();

  await pickLap(page, "Lap A", LAP_8);
  expect(await screen.findByText("Select two different laps to compare")).toBeDefined();
  expect(screen.queryByRole("heading", { name: "Lap totals" })).toBeNull();
});

test("laps of the same time have no winner", async () => {
  await openCompare(PAIR, { laps: [compareLap(7, { lapTime: 90 }), compareLap(8, { lapTime: 90 })] });
  expect(await screen.findByText("Both laps took the same time")).toBeDefined();
  expect(screen.queryByText("Better")).toBeNull();
});

test("the map is colored by what both laps recorded, and goes back to Time for a lap that lacks the chosen channel", async () => {
  const laps = [compareLap(7), compareLap(8), compareLap(9)];
  const page = await openCompare(PAIR, { laps, routes: withChannels(laps, (id) => (id === 9 ? {} : {
    latG: (meter) => (id === 7 && meter > 60 ? 0.5 : 1), longG: () => 0.1,
  })) });
  await waitFor(() => expect(mapMode("Time").getAttribute("aria-pressed")).toBe("true"));
  expect(["Result", "Driving", "Car"].map((name) => within(screen.getByRole("group", { name })).getAllByRole("button").length)).toEqual([2, 3, 4]);
  expect([mapMode("Brake"), mapMode("Balance"), mapMode("Tire wear")].map(({ disabled, textContent }) => [disabled, textContent!.includes("Not sent by ")])).toEqual([[true, true], [true, true], [true, true]]);

  await page.user.click(mapMode("Grip"));
  expect(mapMode("Grip").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("A uses less")).toBeDefined();
  expect(screen.getByRole("img", { name: "Track map colored by Grip" })).toBeDefined();

  await pickLap(page, "Lap B", "Lap 9 — 1:29.000 — Mine · #9");
  await waitFor(() => expect(mapMode("Grip").disabled).toBe(true));
  expect(mapMode("Time").getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByText("A uses less")).toBeNull();
});

test("channels come in categories, one chart per wheel with both laps, and the keyboard moves between categories", async () => {
  const wheels = (frame: number) => ({ "tires.tire-wear": [0, 1, 2, 3].map((wheel) => (frame + wheel) / 1000), "motion.speed": 30 + frame });
  const laps = [compareLap(7), compareLap(8)];
  const { user } = await openCompare(FOCUS, { laps, routes: compareRoutes(laps, wheels) });
  await channels();
  const tabs = within(screen.getByRole("tablist", { name: "Category" }));
  const names = tabs.getAllByRole("tab").map((tab) => tab.textContent!);
  expect(names).toContain("Tires");
  await user.click(tabs.getByRole("tab", { name: "Tires" }));
  const charts = [0, 1, 2, 3].map((wheel) => chartIn(document.querySelector(`[data-channel="tires.tire-wear:${wheel}"]`)!));
  for (const chart of charts) expect(chart.options.series.slice(1).map(({ label }) => String(label).slice(0, 4))).toEqual(["A — ", "B — "]);
  expect(new Set(charts.map((chart) => chart.data[1]![0])).size).toBe(4);
  await user.keyboard("{Home}");
  expect(document.activeElement).toBe(tabs.getByRole("tab", { name: names[0]! }));
  expect(tabs.getByRole("tab", { name: names[0]! }).getAttribute("aria-selected")).toBe("true");
  expect(document.querySelector('[data-channel^="tires."]')).toBeNull();
  await user.keyboard("{ArrowLeft}");
  expect(document.activeElement).toBe(tabs.getByRole("tab", { name: names.at(-1)! }));
});

test("the views are Summary, Spectate, Focus View and Time loss, and the keyboard opens and focuses them", async () => {
  const page = await openCompare(FOCUS);
  await channels();
  const tabs = () => within(screen.getByRole("tablist", { name: "Comparison views" }));
  expect(tabs().getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Summary", "Spectate", "Focus View", "Time loss"]);
  act(() => tabs().getByRole("tab", { name: "Focus View" }).focus());
  for (const [key, name, view] of [["{Home}", "Summary", "summary"], ["{ArrowLeft}", "Time loss", "time-loss"], ["{ArrowRight}", "Summary", "summary"], ["{End}", "Time loss", "time-loss"]] as const) {
    await page.user.keyboard(key);
    await waitFor(() => expect(tabs().getByRole("tab", { name }).getAttribute("aria-selected")).toBe("true"));
    expect(document.activeElement).toBe(tabs().getByRole("tab", { name }));
    expect(search(page).get("view")).toBe(view);
  }
});

test("each zoom narrows every chart, a double-click goes back one step, and a click changes nothing", async () => {
  await openCompare(FOCUS);
  await channels();
  const over = () => chartIn(document.querySelector('[data-channel="inputs.brake:"]')!).over;
  const drag = (from: number, to: number) => {
    const target = over();
    const down = new MouseEvent("pointerdown", { bubbles: true, clientX: from });
    Object.defineProperty(down, "offsetX", { value: from });
    fireEvent(target, down);
    fireEvent(window, new MouseEvent("pointerup", { clientX: to }));
  };
  const settled = (range: string | null) => waitFor(() => expect([...shownRanges()]).toEqual([range]));
  await settled(null);
  drag(20, 80);
  await settled("20-80");
  drag(30, 60);
  await settled("30-60");
  drag(40, 41);
  await settled("30-60");
  fireEvent.dblClick(over());
  await settled("20-80");
  fireEvent.dblClick(over());
  await settled(null);
  fireEvent.dblClick(over());
  await settled(null);
  drag(10, 50);
  await settled("10-50");
});

test.each(["acc", "ac-evo", "f1-2025", "iracing", "fm-2023"] satisfies GameId[])("%s opens a pair of laps in every view", async (gameId) => {
  const laps = [compareLap(7, { gameId }), compareLap(8, { gameId })];
  const { user } = await openCompare(FOCUS, { laps, gameId });
  await channels();
  const contents = {
    Summary: (view) => view.findByText("Lap A is faster by"),
    Spectate: (view) => view.findByText("Circuit overview"),
    "Time loss": (view) => view.findByTestId("time-loss-charts"),
  } satisfies Record<string, (view: ReturnType<typeof within>) => Promise<HTMLElement>>;
  for (const [name, content] of Object.entries(contents)) {
    await user.click(screen.getByRole("tab", { name }));
    expect(await content(within(screen.getByRole("tabpanel", { name })))).toBeDefined();
    expect(screen.queryByText("Something went wrong!")).toBeNull();
  }
});

test("a linked lap the game does not have leaves Lap A empty, and choosing one compares", async () => {
  const page = await openCompare({ ...FOCUS, lapA: 99 });
  await waitFor(() => expect(shownLap("Lap B")).toBe("Lap 8 · 1:28.000"));
  expect(screen.getByText("Select two laps above to compare")).toBeDefined();
  expect(shownLap("Lap A")).toBeNull();
  expect(comparedPairs(page)).toEqual([]);
  await pickLap(page, "Lap A", LAP_7);
  await channels();
  expect(comparedPairs(page)).toEqual([[7, 8]]);
});

test("the AI panel keeps its controls in the header, stays open across the views, and closes from its button", async () => {
  const { user } = await openCompare(FOCUS);
  await channels();
  await user.click(screen.getByRole("button", { name: "AI chat" }));
  expect(screen.getByRole("button", { name: "Clear chat" })).toBeDefined();

  await user.click(screen.getByRole("tab", { name: "Spectate" }));
  const spectate = screen.getByRole("tabpanel", { name: "Spectate" });
  expect(await within(spectate).findByRole("region", { name: "AI chat" })).toBeDefined();
  expect(screen.getAllByRole("button", { name: "Clear chat" })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "AI chat" }).getAttribute("aria-pressed")).toBe("true");

  await user.click(screen.getByRole("tab", { name: "Focus View" }));
  const toggle = await screen.findByRole("button", { name: "AI chat" });
  expect(screen.getByRole("region", { name: "AI chat" })).toBeDefined();
  await user.click(toggle);
  expect(screen.queryByRole("region", { name: "AI chat" })).toBeNull();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
});

test("the comparison chat answers without offering or starting a report of one lap", async () => {
  const laps = [compareLap(7), compareLap(8)];
  const stream = [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "Lap 8 brakes later" }, { type: "text-end", id: "t" }, { type: "finish" }].map((part) => `data: ${JSON.stringify(part)}\n\n`).join("");
  const { user, calls } = await openCompare({ ...FOCUS, ai: 1 }, { laps, settings: { aiProvider: "openai", aiModel: "fixture", openaiApiKeySet: true, chatProvider: "openai", chatModel: "fixture" }, routes: {
    ...compareRoutes(laps),
    "GET /api/laps/7/compare/8/inputs-analyse/status": { status: "none" },
    "POST /api/laps/7/compare/8/inputs-analyse": { analysis: null, cached: false },
    "GET /api/laps/7/compare/8/chat": { messages: [] },
    "GET /api/chats/compare-7-8/generations": { activeThreadId: "compare-7-8", generations: [{ threadId: "compare-7-8", generation: 1, active: true }] },
    "POST /api/laps/7/compare/8/chat": () => new Response(`${stream}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } }),
  } });
  await user.type(await screen.findByRole("textbox", { name: "Message input" }), "Where is lap 8 faster?");
  await user.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByText("Lap 8 brakes later")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Analyse Lap" })).toBeNull();
  expect(calls.filter((call) => /^\/api\/laps\/\d+\/analyse/.test(call.path))).toEqual([]);
});

test("an outdated comparison report says the lap was detected again, and regenerating replaces it", async () => {
  const laps = [compareLap(7), compareLap(8)];
  const report = { segments: [], coaching: [] };
  let regenerated = 0;
  const path = "/api/laps/7/compare/8/inputs-analyse";
  const { user } = await openCompare({ ...PAIR, view: "summary" }, { laps, settings: { aiProvider: "openai", aiModel: "fixture", openaiApiKeySet: true }, routes: {
    ...compareRoutes(laps),
    [`GET ${path}/status`]: { status: "none" },
    [`POST ${path}`]: ({ search }: { search: URLSearchParams }) => {
      if (search.get("cacheOnly") === "true") return { analysis: report, cached: true, outdated: true, staleReason: "lap-redetected" };
      regenerated += Number(search.get("regenerate") === "true");
      return { analysis: report, cached: false };
    },
  } });
  const notice = "This report was generated before the lap was re-detected. Regenerate for an up-to-date report.";
  const shown = await screen.findByText(notice);
  await user.click(within(shown.parentElement!).getByRole("button", { name: "Regenerate" }));
  await waitFor(() => expect(screen.queryByText(notice)).toBeNull());
  expect(regenerated).toBe(1);
});

/** The laps of the start page as "Lap 7, 1:27.000", in the order shown. */
const listedLaps = () => within(screen.getByTestId("compare-start-laps")).getAllByRole("button", { name: /^Lap / }).map((button) => button.getAttribute("aria-label")!);
const listedLap = (number: number) => screen.findByRole("button", { name: new RegExp(`^Lap ${number},`) });
const pairInUrl = (page: Page) => [search(page).get("lapA"), search(page).get("lapB")];

test("Compare starts with the newest track and makes the faster of two picked laps the target", async () => {
  const laps = [compareLap(7), compareLap(8), compareLap(9, { trackId: "3", createdAt: "2026-11-01T12:00:00Z" })];
  const page = await openCompare({}, { laps });
  const { user } = page;
  await listedLap(7);
  expect(listedLaps()).toEqual(["Lap 7, 1:27.000", "Lap 8, 1:28.000"]);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Compare laps" }).disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "AI chat" })).toBeNull();

  await user.click(await listedLap(7));
  await waitFor(() => expect(pairInUrl(page)).toEqual(["7", null]));
  expect(screen.getByRole("heading", { name: "Now pick a second lap" })).toBeDefined();
  await user.click(await listedLap(8));
  await waitFor(() => expect(pairInUrl(page)).toEqual(["8", "7"]));
  expect(screen.getByText("Target lap is faster by")).toBeDefined();
  expect(screen.getByTestId("compare-start-laps")).toBeDefined();

  await user.click(screen.getByRole("button", { name: "Compare laps" }));
  expect(await screen.findByRole("tab", { name: "Summary" })).toBeDefined();
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect((await listedLap(7)).getAttribute("aria-pressed")).toBe("true");
  await user.click(await listedLap(8));
  await waitFor(() => expect(pairInUrl(page)).toEqual([null, "7"]));
});

test("a lap without usable telemetry cannot be picked, and an invalid lap never becomes the target by itself", async () => {
  const laps = [compareLap(6, { isValid: false }), compareLap(7), compareLap(8, { telemetryAvailable: false }), compareLap(9, { processing: { state: "queued", stage: "capture", error: null } })];
  const page = await openCompare({}, { laps });
  await listedLap(7);
  expect((await listedLap(8)).matches(":disabled")).toBe(true);
  expect((await listedLap(9)).matches(":disabled")).toBe(true);
  await page.user.click(await listedLap(6));
  await waitFor(() => expect(pairInUrl(page)).toEqual(["6", null]));
  await page.user.click(await listedLap(7));
  await waitFor(() => expect(pairInUrl(page)).toEqual(["6", "7"]));
});

test("the start page narrows the laps by owner, favorites and notes, keeps the picks, and shows a whole note", async () => {
  const note = "Softer rear, two degrees less wing";
  const laps = [compareLap(7), compareLap(8, { notes: note }), compareLap(9, { isFavorite: true }), compareLap(10, { ownership: "others" })];
  const page = await openCompare({}, { laps });
  const { user } = page;
  await user.click(await listedLap(7));
  await waitFor(() => expect(pairInUrl(page)).toEqual(["7", null]));

  await user.click(screen.getByRole("button", { name: "With notes" }));
  expect(listedLaps()).toEqual(["Lap 8, 1:28.000"]);
  expect(screen.getByText("1 of 3 laps")).toBeDefined();
  await user.hover(screen.getByRole("button", { name: `Note: ${note}` }));
  expect(await screen.findByText(note)).toBeDefined();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(listedLaps()).toHaveLength(3);

  await user.click(screen.getByRole("button", { name: "Favorites" }));
  expect(listedLaps()).toEqual(["Lap 9, 1:29.000, Favorites"]);
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  await user.click(screen.getByRole("button", { name: "Others" }));
  expect(listedLaps()).toEqual(["Lap 10, 1:30.000"]);
  await user.click(await listedLap(10));
  await waitFor(() => expect(pairInUrl(page)).toEqual(["10", "7"]));

  await user.click(screen.getByRole("button", { name: "All" }));
  await user.click(screen.getByRole("button", { name: "Fastest" }));
  expect(listedLaps().map((name) => name.split(",")[0])).toEqual(["Lap 7", "Lap 8", "Lap 9", "Lap 10"]);
});

test("Compare without laps offers to import some", async () => {
  await openCompare({}, { laps: [] });
  expect((await screen.findByRole("link", { name: "Import laps" })).getAttribute("href")).toBe("/acc/sessions");
});
