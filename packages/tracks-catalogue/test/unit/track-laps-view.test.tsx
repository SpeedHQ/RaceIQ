import { screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import type { TrackLap } from "../../contracts/laps";
import { TrackLaps } from "../../ui/track/detail/TrackLaps";
import { desktopHalf, renderPages, THREE_SESSIONS, trackInfo, trackLaps } from "../support/tracks-page";

async function openLaps(laps: TrackLap[], onRefresh = () => {}) {
  const view = await renderPages("fm-2023", "/laps", { laps: () => <TrackLaps track={trackInfo()} laps={laps} onRefresh={onRefresh} title="Laps" showCommunity={false} /> });
  const page = within(desktopHalf(view.container));
  return {
    ...view,
    page,
    rows: () => page.queryAllByTestId(/^track-lap-\d+$/).map((row) => Number(row.dataset.testid!.slice("track-lap-".length))),
    text: (testId: string) => page.getByTestId(testId).textContent,
    pick: async (filter: string, option: string) => {
      await view.user.click(page.getByRole("button", { name: filter }));
      await view.user.click(screen.getByRole("option", { name: option }));
    },
  };
}

afterEach(() => mock.restore());

test("one flat table lists every lap, fastest first, and marks the best valid lap", async () => {
  const { page, rows, text } = await openLaps(THREE_SESSIONS);
  expect(rows()).toEqual([303, 302, 301, 304, 202, 201, 102, 101, 103]);
  expect(text("track-lap-count")).toBe("Laps (9)");
  expect(page.getByRole("columnheader", { name: "Tires" })).toBeDefined();
  expect(text("track-lap-202")).toContain("Medium");
  expect(text("track-lap-304")).toContain("—");
  expect(text("track-lap-302")).toContain("—");
  expect(text("track-lap-301")).toContain("+0.500");
  expect(page.queryByRole("button", { name: "Game splits" })).toBeNull();
});

test("the theoretical best shows its source laps by selecting them", async () => {
  const { page, user } = await openLaps(THREE_SESSIONS);
  await user.click(page.getByTestId("pace-theoretical-laps"));
  expect(page.getByText(/^2 selected$/)).toBeDefined();
  const checked = (lapId: number) => within(page.getByTestId(`track-lap-${lapId}`)).getByRole<HTMLInputElement>("checkbox").checked;
  expect([302, 301, 303].map(checked)).toEqual([true, true, false]);
});

test("the tyre filter narrows the table and its statistics, with unrecorded tyres under Unknown", async () => {
  const { page, rows, text, pick } = await openLaps(THREE_SESSIONS);
  await pick("All tyres", "Medium");
  expect(rows()).toEqual([202, 201]);
  expect(text("track-lap-count")).toBe("Laps (2)");
  expect(text("pace-best")).toContain("1:30.000");
  expect(text("pace-scope")).toContain("2 Laps · 1 Sessions");
  expect(page.queryByTestId("pace-since-first")).toBeNull();
  expect(text("pace-tile-consistency")).not.toContain("vs first session");
  await pick("Medium", "Unknown");
  expect(rows()).toEqual([304]);
  expect(text("pace-best")).toContain("1:29.800");
});

test("the class filter keeps that class, and one compound is enough for a tyre filter", async () => {
  const laps = trackLaps([[31, 1, "1", 90, null, "soft"], [32, 1, "2", 91, null, "soft"], [33, 1, "2", 92, null, "soft"]])
    .map((lap) => (lap.carId === "2" ? { ...lap, carClass: "S", pi: 760 } : lap));
  const { page, rows, pick } = await openLaps(laps);
  expect(page.getByRole("columnheader", { name: "Class" })).toBeDefined();
  expect(page.getByRole("button", { name: "All tyres" })).toBeDefined();
  await pick("All classes", "S");
  expect(rows()).toEqual([32, 33]);
});

test("the table switches between RaceIQ sectors and the game's splits, the statistics stay on sectors", async () => {
  const laps = trackLaps([[21, 1, "1", 90, [30, 30, 30], null], [22, 1, "1", 91, [30, 31, 30], null]])
    .map((lap, index) => ({ ...lap, nativeSectorTimes: index === 0 ? [20, 25, 20, 25] : [21, 25, 20, 25] }));
  const { page, text, user } = await openLaps(laps);
  const sectorColumns = () => page.getAllByRole("columnheader").map((header) => header.textContent!.trim()).filter((label) => /^S\d$/.test(label));
  expect(sectorColumns()).toEqual(["S1", "S2", "S3"]);
  await user.click(page.getByRole("button", { name: "Game splits" }));
  expect(sectorColumns()).toEqual(["S1", "S2", "S3", "S4"]);
  expect(text("track-lap-21")).toContain("25.000");
  expect(text("pace-theoretical-total")).toBe("1:30.000");
  await user.click(page.getByRole("button", { name: "Sectors" }));
  expect(sectorColumns()).toEqual(["S1", "S2", "S3"]);
});

test("laps without sectors, tyres or class get none of those columns and filters", async () => {
  const laps = trackLaps([[11, 1, "1", 92, null, null], [12, 1, "1", 91.5, null, null]]).map((lap) => ({ ...lap, carClass: "", pi: 0 }));
  const { page, rows, text } = await openLaps(laps);
  expect(rows()).toEqual([12, 11]);
  expect(page.queryByRole("button", { name: /^All (tyres|classes)$/ })).toBeNull();
  expect(page.queryByRole("columnheader", { name: /^(Tires|Class|S\d)$/ })).toBeNull();
  expect(text("pace-best")).toContain("1:31.500");
  expect(page.queryByTestId("pace-theoretical")).toBeNull();
  expect(text("pace-sector-ranges")).toContain("—");
  expect(text("pace-tile-left-on-table")).toContain("—");
  expect(text("pace-tile-consistency")).toContain("0.250s");
  expect(text("pace-by-car")).toContain("Fixture car 1");
});

test("Replay and Compare open the selected laps, and wait while a lap is still being prepared", async () => {
  const preparing = THREE_SESSIONS.map((lap) => (lap.lapId === 303 ? { ...lap, processing: { state: "processing" as const, stage: null, error: null } } : lap));
  const { page, user, router } = await openLaps(preparing);
  const row = (lapId: number) => within(page.getByTestId(`track-lap-${lapId}`));
  const replay = (lapId: number) => row(lapId).getByRole<HTMLButtonElement>("button", { name: "Replay" });
  const compare = () => page.getByRole<HTMLButtonElement>("button", { name: "Compare" });
  expect([303, 302].map((lapId) => replay(lapId).disabled)).toEqual([true, false]);

  await user.click(row(303).getByRole("checkbox"));
  await user.click(row(302).getByRole("checkbox"));
  expect(compare().disabled).toBe(true);
  await user.click(row(303).getByRole("checkbox"));
  await user.click(row(301).getByRole("checkbox"));
  expect(compare().disabled).toBe(false);
  await user.click(compare());
  await waitFor(() => expect(router.state.location.pathname).toBe("/fm23/compare"));
  expect(router.state.location.search as object).toEqual({ track: "110", lapA: 302, lapB: 301, carA: "1", carB: "1" });
});

test("Replay opens the lap in its session", async () => {
  const { page, user, router } = await openLaps(THREE_SESSIONS);
  await user.click(within(page.getByTestId("track-lap-202")).getByRole("button", { name: "Replay" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/fm23/sessions/2/replay/202"));
});

for (const [failure, reply, message] of [
  ["cannot be sent", () => { throw new TypeError("Failed to fetch"); }, "Failed to fetch"],
  ["is refused", () => Response.json({ error: "Database is locked" }, { status: 500 }), "Database is locked"],
] as const) test(`selected laps are deleted after confirming, and stay selected with the reason when the request ${failure}`, async () => {
  const requests: [string, unknown][] = [];
  let online = false;
  spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push([new URL(String(input), "http://localhost").pathname, JSON.parse(String(init?.body))]);
    if (!online) return reply();
    return Response.json({ deleted: 2 });
  }) as typeof fetch);
  const onRefresh = mock(() => {});
  const { page, user } = await openLaps(THREE_SESSIONS, onRefresh);
  for (const lapId of [302, 301]) await user.click(within(page.getByTestId(`track-lap-${lapId}`)).getByRole("checkbox"));
  await user.click(page.getByRole("button", { name: "Delete (2)" }));
  expect(requests).toEqual([]);
  await user.click(page.getByRole("button", { name: "Yes" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect((await page.findByRole("alert")).textContent).toBe(message);
  expect(page.getByRole<HTMLButtonElement>("button", { name: "Yes" }).disabled).toBe(false);
  expect(onRefresh).not.toHaveBeenCalled();
  expect(page.getByText(/^2 selected$/)).toBeDefined();
  for (const lapId of [302, 301]) expect(page.getByTestId(`track-lap-${lapId}`)).toBeDefined();

  await user.click(page.getByRole("button", { name: "Cancel" }));
  await user.click(page.getByRole("button", { name: "Delete (2)" }));
  expect(page.queryByRole("alert")).toBeNull();

  online = true;
  await user.click(page.getByRole("button", { name: "Yes" }));
  await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
  expect(requests).toEqual([["/api/laps/bulk-delete", { ids: [302, 301] }], ["/api/laps/bulk-delete", { ids: [302, 301] }]]);
  expect(page.queryByText(/ selected$/)).toBeNull();
});
