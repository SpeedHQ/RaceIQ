import { renderWithQueries, screen, testQueryClient, waitFor, within } from "@raceiq/test-dom";
import { beforeEach, describe, expect, test } from "bun:test";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { ExperimentWidgetOffer } from "../../ui/components/ExperimentWidgetOffer";
import { StreamOverlay } from "../../ui/components/StreamOverlay";
import { useOverlayData } from "../../ui/hooks/useOverlayData";
import { SAMPLE_EXPERIMENT_RUN } from "../../ui/lib/experiment-run";
import { OverlayApi } from "../support/overlay-api";

initGameAdapters();

const RUN: ExperimentRunView = {
  ...SAMPLE_EXPERIMENT_RUN,
  id: 7,
  revision: 3,
  experimentId: 2,
  gameId: "ac-evo",
  version: { id: 31, label: "v2", kind: "setup", setupFileName: "race_v2.carsetup", bestLapSec: null },
  comparedVersion: null,
  state: "waiting-setup",
  pauseReason: null,
  endReason: null,
  targetLaps: 5,
  cleanLaps: 0,
  lastLap: null,
  changes: [{ label: "Front anti-roll bar", from: "3", to: "2" }],
  verdict: null,
  verdictDeltaSec: null,
  endedAt: null,
};

let api: OverlayApi;
let run: ExperimentRunView | null;
let failing: boolean;

beforeEach(() => {
  api = OverlayApi.install();
  failing = false;
  telemetryStore.actions.setConnected(true);
  api.intercept = ({ path }) => {
    if (path === "/api/experiments/run") return Response.json({ run });
    if (!path.startsWith("/api/experiments/runs/")) return undefined;
    if (failing) return Response.json({ error: "failed" }, { status: 500 });
    run = {
      ...run!,
      revision: run!.revision + 1,
      ...(path.endsWith("/end") ? { state: "ended", endReason: "driver", endedAt: new Date().toISOString() } : { state: "recording", pauseReason: null }),
    };
    return Response.json({ run });
  };
});

function Widget() {
  const config = { widget: "experiment" as const, unit: "metric" as const, opacity: 1 };
  return <StreamOverlay config={config} data={useOverlayData(config)} interactive />;
}

async function openWidget(open: ExperimentRunView) {
  run = open;
  const { user } = renderWithQueries(<Widget />);
  const widget = await waitFor(() => screen.getByRole("region", { name: "Experiment" }));
  const controls = within(widget);
  return {
    controls,
    text: () => widget.textContent,
    press: (name: string) => user.click(controls.getByRole("button", { name })),
    sent: () => api.sent("POST", "/api/experiments/runs/").map(({ path }) => path),
  };
}

describe("experiment widget", () => {
  test("confirms the setup, keeps going, then ends the run", async () => {
    const widget = await openWidget(RUN);
    for (const shown of ["Waiting · v2", "Front anti-roll bar 3 → 2", "File: race_v2.carsetup"]) expect(widget.text()).toContain(shown);
    await widget.press("I've loaded it");
    await waitFor(() => expect(widget.text()).toContain("0 / 5 laps"));

    await widget.press("End run");
    expect(widget.text()).toContain("End this run?");
    await widget.press("Keep going");
    expect(widget.text()).toContain("Recording · v2");
    expect(widget.sent()).toEqual(["/api/experiments/runs/7/confirm-setup"]);

    await widget.press("End run");
    await widget.press("End run");
    await waitFor(() => expect(widget.text()).toContain("Not enough laps"));
    expect(widget.controls.queryByRole("button")).toBeNull();
    expect(widget.sent()).toEqual(["/api/experiments/runs/7/confirm-setup", "/api/experiments/runs/7/end"]);
  });

  test("a failed resume keeps the paused run and says why", async () => {
    failing = true;
    const widget = await openWidget({ ...RUN, state: "paused", pauseReason: "restarted" });
    await widget.press("Resume");
    await waitFor(() => expect(widget.controls.getByRole("alert").textContent).toBe("That didn't work. Try again."));
    expect(widget.text()).toContain("RaceIQ restarted");
    expect(widget.controls.getByRole("button", { name: "Resume" })).toHaveProperty("disabled", false);
  });

  test("shows nothing without an open run", () => {
    const queryClient = testQueryClient();
    queryClient.setQueryData(["experiment-run"], null);
    const { container } = renderWithQueries(<Widget />, queryClient);
    expect(container.textContent).toBe("");
  });
});

test("the offer adds the widget to a copy of the starter in use and does not come back", async () => {
  run = RUN;
  const starter = api.active("ac-evo").layout.placements.map(({ widget }) => widget);
  const { user } = renderWithQueries(<ExperimentWidgetOffer />);
  const offer = await waitFor(() => screen.getByRole("complementary", { name: "See your run in game" }));
  await user.click(within(offer).getByRole("button", { name: "Add" }));
  await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
  expect(api.presets).toHaveLength(1);
  expect(api.selections["ac-evo"]).toBe(api.presets[0]!.id);
  expect(api.active("ac-evo").layout.placements.map(({ widget }) => widget)).toEqual([...starter, "experiment"]);
  expect(api.settings.experimentWidgetOfferDismissed).toBe(true);
});
