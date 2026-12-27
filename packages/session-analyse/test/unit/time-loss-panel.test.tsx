import { act, answerRequests, renderWithQueries, screen, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { getLocale, overwriteGetLocale } from "@raceiq/client-platform/runtime";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { TimeLossPanel } from "../../ui/time-loss/TimeLossPanel";
import { lapMeta } from "../support/review-page";
import { alignedAnswer, LAPS, readLoss, timeLossRoutes } from "../support/time-loss";

const locale = getLocale;
afterEach(() => {
  mock.restore();
  overwriteGetLocale(locale);
});

/** A replay clock at `time` that moves when the panel seeks. */
function replayClock(time: number) {
  const listeners = new Set<() => void>();
  const moveTo = (next: number) => {
    time = next;
    for (const listener of listeners) listener();
  };
  return {
    moveTo: (next: number) => act(() => moveTo(next)),
    playback: { getTime: () => time, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, seek: moveTo },
  };
}

function openPanel({ laps = LAPS, lap = laps[1]!, reference = null, extra = {} }: { laps?: LapMeta[]; lap?: LapMeta; reference?: LapMeta | null; extra?: Record<string, object> } = {}) {
  answerRequests(timeLossRoutes(laps, extra));
  const clock = replayClock(0);
  const page = renderWithQueries(<GameRouteProvider value="acc"><TimeLossPanel gameId="acc" lap={lap} reference={reference} playback={clock.playback} /></GameRouteProvider>);
  return { ...page, clock };
}

const panel = () => within(screen.getByTestId("time-loss-panel"));
const currentCorner = () => screen.getAllByTestId("corner-loss-row").find((row) => row.getAttribute("aria-current") === "true")?.textContent;
const marker = () => screen.getByTestId("map-playhead").getAttribute("cx");

test("the replayed lap loses time to the fastest other lap of its session, or to the lap it is compared with", async () => {
  const replay = openPanel();
  expect(await readLoss("time-loss-panel")).toEqual({ corners: ["T1+0.10", "T2+0.60", "T3+0.30"], gap: "+1.00" });
  expect(screen.getByTestId("time-loss-reference").textContent).toBe("against Lap 1 · 1:31.000");
  replay.unmount();

  openPanel({ reference: LAPS[2]! });
  expect(await readLoss("time-loss-panel")).toEqual({ corners: ["T1-0.10", "T2-0.60", "T3-0.30"], gap: "-1.00" });
  expect(screen.getByTestId("time-loss-reference").textContent).toBe("against Lap 3 · 1:33.000");
});

test("the map marker and current corner follow playback, and a corner moves the replay to its start", async () => {
  const { clock, user } = openPanel();
  await readLoss("time-loss-panel");
  const start = marker();
  expect(start).toMatch(/\d/);
  expect(currentCorner()).toBe("T1+0.10");
  clock.moveTo(50);
  expect(marker()).not.toBe(start);
  expect(currentCorner()).toBe("T2+0.60");
  await user.click(screen.getAllByTestId("corner-loss-row")[2]!);
  expect(clock.playback.getTime()).toBeCloseTo(6 * 9.1 + 0.7, 3);
  expect(currentCorner()).toBe("T3+0.30");
  expect(screen.getByTestId("corner-card").textContent).toContain("T3+0.30");
});

test("a session with one valid lap says that time loss needs a second", async () => {
  openPanel({ laps: [lapMeta(101, { isValid: false }), lapMeta(102)] });
  expect(await screen.findByText("Time loss needs a second valid lap in this session.")).toBeDefined();
});

test("a track without corner data shows the map and the loss of the whole lap", async () => {
  openPanel({ extra: { "GET /api/tracks/2/corners": [] } });
  expect((await screen.findByTestId("time-loss-no-corners")).textContent).toBe("No corner data for this track. Showing the whole lap.");
  expect(panel().getByTestId("time-loss-gap").textContent).toBe("+1.00");
  expect(panel().getByTestId("time-loss-map")).toBeDefined();
  expect(screen.queryAllByTestId("corner-loss-row")).toHaveLength(0);
});

test("a telemetry failure offers Retry, which shows the loss", async () => {
  let failing = true;
  const answer = alignedAnswer();
  const { user } = openPanel({ extra: { "POST /api/laps/aligned-telemetry": (call: Parameters<typeof answer>[0]) => (failing ? Response.json({ error: "unavailable" }, { status: 500 }) : answer(call)) } });
  expect((await screen.findByRole("alert")).textContent).toContain("Could not load telemetry for these laps.");
  failing = false;
  await user.click(panel().getByRole("button", { name: "Retry" }));
  expect((await readLoss("time-loss-panel")).gap).toBe("+1.00");
});

test("in German the panel has no English words left", async () => {
  overwriteGetLocale(() => "de");
  openPanel();
  await readLoss("time-loss-panel");
  expect(screen.getByTestId("time-loss-reference").textContent).toBe("gegen Runde 1 · 1:31.000");
  expect(panel().queryAllByText(/\b(against|Corners|Slowest|Reference)\b/)).toEqual([]);
});
