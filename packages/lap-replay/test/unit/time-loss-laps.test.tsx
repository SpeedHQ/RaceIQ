import { screen } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { createSpectateController } from "../../ui/spectate-replay";
import { openWorkspace, ownPage, settingsServer } from "../support/workspace-dock";
import { compareView, replayView } from "../support/workspace-replay";
import { lapMeta, recording, replaySession } from "../support/workspace-session";

afterEach(() => {
  mock.restore();
  localStorage.clear();
});
const laps = () => screen.getByRole("status", { name: "Time loss laps" }).textContent;

test("the comparison shows the time loss of lap A against lap B", async () => {
  const pair = replaySession();
  await openWorkspace(settingsServer(ownPage(["spectate-time-loss-panel"])), { content: compareView(pair, createSpectateController(pair.a, pair.b)) });
  expect(laps()).toBe("Lap 1 against lap 2");
});

test("a single replay shows the time loss of its own lap and names no lap to compare with", async () => {
  await openWorkspace(settingsServer(ownPage(["replay-time-loss-panel"]), "replay-panel-width"), { content: replayView({ gameId: "fm-2023", lap: lapMeta(2), replay: recording({ lapId: 2 }) }) });
  expect(laps()).toBe("Lap 2 alone");
});
