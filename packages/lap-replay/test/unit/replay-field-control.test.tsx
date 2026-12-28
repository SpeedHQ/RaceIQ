import { screen, waitFor } from "@raceiq/test-dom";
import type { ReplayWindowRequest } from "@raceiq/lap-replay-contracts";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { lapWindow } from "../support/field-window";
import { startedRenderer } from "../support/fake-renderer";
import { GEOGRAPHIC, openSpectate } from "../support/spectate-session";
import { lapMeta } from "../support/workspace-session";

afterEach(() => {
  mock.restore();
  localStorage.clear();
});

const LAP_SECONDS = 12, LAP_METRES = 600;
const secondsOf = (id: number) => id;
const quiet = () => spyOn(console, "warn").mockImplementation(() => {});
const others = (count: number): LapMeta[] => Array.from({ length: count }, (_, index) => lapMeta(11 + index, { gameId: "fm-2023", lapTime: secondsOf(11 + index) }));
const laps = () => screen.getByLabelText<HTMLSelectElement>("More laps");

/** Laps that drive lap A's straight, `behind` metres to its side, at one speed for `lapSeconds`. */
function windows({ ids, axis, start, end }: ReplayWindowRequest, unavailable: readonly number[] = []) {
  return { axis, laps: ids.map((id) => {
    if (unavailable.includes(id)) return { lapId: id, status: "unavailable" as const };
    const seconds = secondsOf(id);
    const first = axis === "time" ? start / seconds : start, last = Math.min(1, axis === "time" ? end / seconds : end);
    const samples = Array.from({ length: 101 }, (_, index) => first + (last - first) * index / 100).filter((share) => share <= 1)
      .map((share) => ({ t: share * seconds, f: share, x: share * LAP_METRES, z: id - 11 }));
    return lapWindow(id, samples, seconds);
  }) };
}
const dots = () => Array.from(document.querySelectorAll<SVGCircleElement>("[data-field-lap]")).filter((dot) => dot.style.display !== "none")
  .map((dot) => ({ id: Number(dot.dataset.fieldLap), x: Number(dot.getAttribute("cx")) }));
/** Where lap A's own dot stands across the map. */
const carA = () => Number(document.querySelector("[data-spectate-overview] circle[aria-label='A']")!.getAttribute("cx"));

const WINDOW = "POST /api/laps/replay-window";

test("more laps are off until chosen, are remembered, and leave with Off", async () => {
  const answer = ({ body }: { body: ReplayWindowRequest }) => windows(body);
  const first = await openSpectate({ otherLaps: others(12), routes: { [WINDOW]: answer } });
  first.seek(6);
  expect(laps().value).toBe("off");
  expect(dots()).toEqual([]);
  expect(first.calls.filter(({ path }) => path.endsWith("/replay-window"))).toEqual([]);

  await first.user.selectOptions(laps(), "10");
  await waitFor(() => expect(screen.getByText("10 added")).toBeDefined());
  expect(first.clock().playing).toBe("false");
  expect(dots()).toHaveLength(10);
  first.unmount();

  const again = await openSpectate({ otherLaps: others(12), routes: { [WINDOW]: answer } });
  expect(laps().value).toBe("10");
  await waitFor(() => expect(dots()).toHaveLength(10));
  await again.user.selectOptions(laps(), "off");
  expect(dots()).toEqual([]);
  expect(screen.queryByText("10 added")).toBeNull();
});

test("the fastest laps stand on the map where they were, by lap position and by time, and finished laps leave", async () => {
  const { user, seek, lock, calls } = await openSpectate({ otherLaps: others(12), routes: { [WINDOW]: ({ body }: { body: ReplayWindowRequest }) => windows(body) } });
  await user.selectOptions(laps(), "10");
  await waitFor(() => expect(dots()).toHaveLength(10));
  expect((calls.find(({ path }) => path.endsWith("/replay-window"))!.body as ReplayWindowRequest).ids).toEqual(Array.from({ length: 10 }, (_, index) => 11 + index));
  seek(0);
  const start = carA();
  seek(LAP_SECONDS);
  const width = carA() - start;
  seek(6);
  await waitFor(() => { for (const dot of dots()) expect(dot.x).toBeCloseTo(start + width / 2, 0); });

  await user.click(lock());
  await waitFor(() => { for (const { id, x } of dots()) expect(x).toBeCloseTo(start + width * 6 / secondsOf(id), 0); });
  expect(dots()).toHaveLength(10);
  seek(11.5);
  await waitFor(() => expect(dots().map(({ id }) => id)).toEqual(Array.from({ length: 9 }, (_, index) => 12 + index)));
});

test("playing across window edges keeps every car on the map and moving", async () => {
  const { user, seek, lock, frame, time, calls } = await openSpectate({ otherLaps: others(3), routes: { [WINDOW]: ({ body }: { body: ReplayWindowRequest }) => windows(body) } });
  await user.click(lock());
  await user.selectOptions(laps(), "10");
  seek(0.5);
  await waitFor(() => expect(dots()).toHaveLength(3));
  await user.click(screen.getByRole("button", { name: "Play replay" }));
  let now = performance.now(), previous = dots();
  await frame(now);
  while (time() < 10.5) {
    await frame(now += 250);
    const current = dots();
    expect(current).toHaveLength(3);
    for (const [index, { x }] of current.entries()) expect(x).toBeGreaterThan(previous[index]!.x);
    previous = current;
  }
  const requests = calls.filter(({ path }) => path.endsWith("/replay-window")).map(({ body }) => body as ReplayWindowRequest);
  expect(requests.filter(({ axis }) => axis === "time").map(({ start }) => start)).toEqual([0, 5, 10]);
});

test("a failed window keeps the cars where they were until Retry loads it", async () => {
  let broken = false;
  quiet();
  const { user, seek, lock } = await openSpectate({ otherLaps: others(3), routes: { [WINDOW]: ({ body }: { body: ReplayWindowRequest }) => broken ? new Response("{}", { status: 500 }) : windows(body) } });
  await user.click(lock());
  await user.selectOptions(laps(), "10");
  seek(1);
  await waitFor(() => expect(dots()).toHaveLength(3));
  const held = dots();
  broken = true;
  seek(11);
  await waitFor(() => expect(screen.getByText("More laps could not be loaded")).toBeDefined());
  expect(dots()).toHaveLength(3);
  broken = false;
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.getByText("3 added")).toBeDefined());
  expect(dots()[0]!.x).toBeGreaterThan(held[0]!.x + 50);
});

test("laps that cannot be read are counted while the others drive on, on the map and in the scene", async () => {
  const { user, frame } = await openSpectate({ renderer: true, otherLaps: others(5), routes: { [WINDOW]: ({ body }: { body: ReplayWindowRequest }) => windows(body, [12, 14]) } });
  await user.selectOptions(laps(), "98");
  await waitFor(() => expect(screen.getByText("2 could not be loaded")).toBeDefined());
  expect(document.querySelector("[data-replay-field]")!.textContent).toContain("3 added");
  await frame();
  expect(dots().map(({ id }) => id)).toEqual([11, 13, 15]);
  const field = startedRenderer().received.findLast((message) => message.type === "field");
  expect(field?.field?.lapCount).toBe(5);
  expect(field?.field?.windows.length).toBeGreaterThan(0);
});

test("a game without car positions disables the choice and says why", async () => {
  await openSpectate({ gameId: "iracing", loaded: "parts", recordings: { a: GEOGRAPHIC, b: GEOGRAPHIC }, otherLaps: others(3) });
  expect(laps().disabled).toBe(true);
  expect(document.getElementById(laps().getAttribute("aria-describedby")!)!.textContent).toBe("This game does not record car positions");
});
