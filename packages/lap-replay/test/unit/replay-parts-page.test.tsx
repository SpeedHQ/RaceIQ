import { answerRequests, fireEvent, renderWithQueries, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { useLapReplayParts } from "@raceiq/client-platform/hooks/replay-parts";
import { isPlaying, page, Replay, replayStage, replayTime, seekTo } from "../support/corner-replay";
import { splitReplay } from "../support/replay-parts";
import { lapMeta, recording } from "../support/workspace-session";

afterEach(() => {
  mock.restore();
  localStorage.clear();
});

const LAP = lapMeta(1);
const WAITING_FOR_LAP = "Available once the whole lap has loaded.";
/** A 12-second lap in three parts of four seconds. */
const { list, parts } = splitReplay(recording(), [40, 80]);

function LapPage() {
  const { source, loading, error } = useLapReplayParts(LAP.id);
  if (error) return <p role="alert">{error.message}</p>;
  return source ? <Replay gameId="fm-2023" lap={LAP} replay={source} loading={loading} /> : null;
}

/** A server that answers a part once `serve` allows it, or with the error `refuse` set for it. */
function openPage() {
  const stage = replayStage();
  const served = parts.map(() => Promise.withResolvers<void>());
  const refused = new Map<number, Response>();
  let revision = "first";
  const asked: string[] = [];
  answerRequests({
    "GET /api/laps": [LAP],
    "GET /api/laps/1/replay-parts": () => ({ ...list, revision }),
    "GET /api/laps/1/replay-summary": { insights: [] },
    ...Object.fromEntries(parts.map(({ buffer }, index) => [`GET /api/laps/1/replay-parts/${index}`, async () => {
      asked.push(`${revision}:${index}`);
      await served[index]!.promise;
      return refused.get(index)?.clone() ?? new Response(buffer);
    }])),
  });
  renderWithQueries(page(<LapPage />, "fm-2023"));
  return {
    stage, asked,
    serve: (...indexes: number[]) => { for (const index of indexes) served[index]!.resolve(); },
    refuse: (index: number, status: number, body: object) => { refused.set(index, Response.json(body, { status })); },
    accept: (index: number) => { refused.delete(index); },
    changeRecording: () => { revision = "second"; },
  };
}
const whenLoaded = () => screen.findByText("The whole lap is loaded.");

test("the lap plays with only its first part; what needs the whole lap waits for the others", async () => {
  const { stage, serve } = openPage();
  serve(0);
  await screen.findByText("Loading the rest of the lap...");
  expect(screen.getByLabelText("Packet").textContent).toMatch(/\d/);
  fireEvent.click(screen.getByRole("button", { name: "Timings" }));
  expect(screen.getByText(WAITING_FOR_LAP)).toBeDefined();
  screen.getByRole("button", { name: "Play replay" }).click();
  stage.run(1);
  expect(replayTime()).toBeGreaterThan(0.8);
  serve(1, 2);
  await whenLoaded();
  expect(screen.queryByText(WAITING_FOR_LAP)).toBeNull();
  expect(isPlaying()).toBe(true);
});

test("a part that does not load names its stretch, and Retry loads it", async () => {
  const { serve, refuse, accept } = openPage();
  refuse(1, 500, { error: "Disk error" });
  serve(0, 1, 2);
  const alert = await screen.findByText(/^Could not load \d/);
  expect(alert.textContent).toBe("Could not load 00:04.000–00:08.000.Retry");
  expect(screen.getByRole("button", { name: "Play replay" })).toBeDefined();
  accept(1);
  within(alert).getByRole("button", { name: "Retry" }).click();
  await whenLoaded();
  expect(screen.queryByText(/^Could not load \d/)).toBeNull();
});

test("a changed recording is read again without losing the position", async () => {
  const { asked, serve, refuse, accept, changeRecording } = openPage();
  serve(0, 1);
  await screen.findByText("Loading the rest of the lap...");
  seekTo(6);
  await waitFor(() => expect(screen.getByLabelText("Packet").textContent).toBe("61"));
  refuse(2, 409, { error: "The recording changed", code: "REPLAY_CHANGED" });
  changeRecording();
  serve(2);
  await waitFor(() => expect(asked).toContain("second:1"));
  accept(2);
  await waitFor(() => expect(asked).toContain("second:2"));
  expect(replayTime()).toBe(6);
  expect(asked.filter((part) => part.startsWith("second"))[0]).toBe("second:1");
});

test("a lap deleted while it loads says so and stops the replay", async () => {
  const { serve, refuse } = openPage();
  serve(0);
  await screen.findByRole("button", { name: "Play replay" });
  refuse(2, 404, { error: "Lap not found", code: "LAP_NOT_FOUND" });
  serve(2);
  expect(await screen.findByText("Lap not found")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Play replay" })).toBeNull();
});
