import { act, fireEvent, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { openCompare } from "../support/compare-page";
import { drawnTexts, withLayoutWidth, withoutGraphics } from "../support/replay-lap";

const PAIR = { track: "2", carA: "1", carB: "1", lapA: 7, lapB: 8, view: "compare" as const };

beforeEach(() => {
  localStorage.clear();
  drawnTexts();
  withoutGraphics();
  withLayoutWidth(1600);
});
afterEach(() => mock.restore());

const selectedView = () => screen.getAllByRole("tab", { name: /^(Focus View|Spectate)$/, selected: true }).map((tab) => tab.textContent);
const position = () => screen.findByRole<HTMLInputElement>("slider", { name: "Replay position" });

async function openSpectate() {
  const page = await openCompare(PAIR);
  const show = async (view: "Focus View" | "Spectate") => {
    await page.user.click(screen.getByRole("tab", { name: view }));
    await waitFor(() => expect(selectedView()).toEqual([view]));
  };
  await screen.findByTestId("compare-telemetry-channels");
  await show("Spectate");
  await position();
  return { ...page, show };
}

test("switching between Focus View and Spectate downloads every part of both laps once", async () => {
  const { calls, show } = await openSpectate();
  for (const view of ["Focus View", "Spectate", "Focus View", "Spectate"] as const) await show(view);
  await position();
  const replayFiles = calls.map(({ path }) => path).filter((path) => /\/(replay-parts|replay-summary|semantic-telemetry)/.test(path));
  expect(replayFiles.toSorted()).toEqual([7, 8].flatMap((lap) => [`/api/laps/${lap}/replay-parts`, `/api/laps/${lap}/replay-parts/0`, `/api/laps/${lap}/replay-summary`]));
});

test("browser Back and Forward return to Spectate at the same replay time, still paused", async () => {
  const { router, show } = await openSpectate();
  fireEvent.change(await position(), { target: { value: "1.2" } });
  await show("Focus View");
  await show("Spectate");
  const time = Number((await position()).value);
  expect(time).toBeCloseTo(1.2, 1);
  act(() => router.history.back());
  await waitFor(() => expect(selectedView()).toEqual(["Focus View"]));
  act(() => router.history.forward());
  await waitFor(() => expect(selectedView()).toEqual(["Spectate"]));
  expect(Number((await position()).value)).toBeCloseTo(time, 2);
  expect(screen.getByRole("button", { name: "Play replay" })).toBeDefined();
});
