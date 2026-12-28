import { screen } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { CompactRaceStrategy, LiveRaceStrategy } from "../../ui/LiveRaceStrategy";
import { carId, evidenceFrom, fakeApi, gameId, pageRoutes, planStint, racePlan, renderRouted, restoreApi, stintSummary, trackId } from "../support/planner-ui";

afterEach(restoreApi);

test("a plan built from several sessions forecasts fuel and tire life from their combined rates and links each session", async () => {
  const sources = [stintSummary(), stintSummary({ id: "stint-2", sessionId: 9 })];
  const { baseline } = evidenceFrom(...sources);
  const plan = racePlan({ stints: [5, 10].map((endLap) => ({ ...planStint(endLap, { startFuel: 0.6 }), evidence: null, baseline })) });
  fakeApi(pageRoutes([plan], { "GET /api/race-plans/active": { plans: [plan] } }));
  renderRouted(<><LiveRaceStrategy gameId={gameId} carId={carId} trackId={trackId} pi={800} currentLap={1} /><CompactRaceStrategy plan={plan} currentLap={1} /></>);

  const links = await screen.findAllByRole<HTMLAnchorElement>("link", { name: /^Session \d/ });
  expect(links.map((link) => [link.textContent!.split(" · ")[0], new URL(link.href, "http://localhost").pathname, new URL(link.href, "http://localhost").hash])).toEqual(
    baseline.sources.map((source) => [`Session ${source.sessionId}`, `/fm23/sessions/${source.sessionId}/analyse/debrief`, `#stint-${source.id}`]));
  expect(links).toHaveLength(2);
  expect(screen.getByTestId("race-strategy-summary").textContent).toContain("50.0%");
  expect(screen.getAllByTestId("race-strategy-tire-life").map((row) => [...row.querySelectorAll("td")].slice(1).map((cell) => cell.firstChild!.textContent)))
    .toEqual(Array.from({ length: 4 }, () => ["30.0", "40.0"]));
});
