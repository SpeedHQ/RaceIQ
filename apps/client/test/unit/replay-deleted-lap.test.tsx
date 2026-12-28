import { screen } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { openAnalyse } from "../support/analyse-page";
import { withLayoutWidth, withoutGraphics } from "../support/replay-lap";

beforeEach(() => {
  localStorage.clear();
  withoutGraphics();
  withLayoutWidth(1600);
});
afterEach(() => mock.restore());

test("a lap deleted before its replay loads says that it was not found", async () => {
  await openAnalyse({ routes: { "GET /api/laps/7/replay-parts": () => Response.json({ error: "Lap not found" }, { status: 404 }) } });
  expect((await screen.findByText("Lap not found")).closest('[role="alert"]')).not.toBeNull();
  expect(screen.queryByRole("slider", { name: "Replay position" })).toBeNull();
});
