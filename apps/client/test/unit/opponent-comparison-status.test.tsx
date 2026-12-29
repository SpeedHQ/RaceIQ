import { renderWithQueries, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, spyOn, test } from "bun:test";
import type { OpponentLapCatalog } from "@raceiq/lap-replay-contracts";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { CompareSearch } from "@raceiq/client-platform/routes/game-routes";
import { getLocale, overwriteGetLocale } from "@raceiq/client-platform/runtime";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from "@tanstack/react-router";
import { LapComparison } from "../../src/components/comparison/LapComparison";
import { ControlLabelsHost } from "../../src/features/control-labels-host";
import { catalogOf, compareButton, opponentLap, playerLap, select } from "../support/opponent-laps";

let restore = () => {};
const locale = getLocale;
afterEach(() => {
  restore();
  overwriteGetLocale(locale);
});

function openComparison(catalog: OpponentLapCatalog, { lap = playerLap(), search = {} }: { lap?: LapMeta; search?: Partial<CompareSearch> } = {}) {
  const requests: string[] = [];
  const exports: Record<string, string>[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
    const { pathname, searchParams } = new URL(String(input), "http://localhost");
    requests.push(pathname);
    if (pathname === "/api/laps") return Response.json([lap]);
    if (pathname === "/api/laps/7/opponent-laps") return Response.json(catalog);
    if (pathname === "/api/laps/export-zip") {
      exports.push(Object.fromEntries(searchParams));
      return Response.json({ error: "Export refused" }, { status: 500 });
    }
    if (pathname === "/api/laps/7/opponent-comparison") return Response.json({ mode: "timing-only", sectorDeltas: [], traces: [] });
    return Response.json({});
  }) as typeof globalThis.fetch);
  restore = () => fetch.mockRestore();
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: ["/"] }) });
  const view = renderWithQueries(
    <RouterContextProvider router={router as never}>
      <GameRouteProvider value="lmu">
        <ControlLabelsHost>
          <LapComparison initialSearch={{ track: lap.trackId, carA: lap.carId, lapA: lap.id, reference: "opponent", ...search } as CompareSearch} />
        </ControlLabelsHost>
      </GameRouteProvider>
    </RouterContextProvider>,
  );
  const catalogReads = () => requests.filter((path) => path === "/api/laps/7/opponent-laps").length;
  return { ...view, catalogReads, requests, exports };
}

const shownState = (state: string) => waitFor(() => {
  const element = document.querySelector(`[data-opponent-state="${state}"]`);
  expect(element).not.toBeNull();
  return element!.textContent!;
});
const usable = () => [select("Driver"), select("Recorded opponent lap"), compareButton()].filter((control) => !control.disabled);

test("every preparation state is named and blocks choosing an opponent", async () => {
  const shown: Record<string, string> = {};
  for (const [state, extra] of Object.entries({
    "waiting-finalization": { indexState: "waiting-finalization" }, queued: { indexState: "queued" }, building: { indexState: "building" }, failed: { indexState: "failed" },
    "ready-empty": {}, "not-recorded": { opponentRetention: "not-recorded" }, removed: { opponentRetention: "removed" },
  } satisfies Record<string, Partial<OpponentLapCatalog>>)) {
    const { unmount } = openComparison(catalogOf(extra));
    shown[state] = await shownState(state);
    expect(usable()).toEqual([]);
    expect(screen.queryByTestId("opponent-comparison")).toBeNull();
    unmount();
    restore();
  }
  expect(shown).toEqual({
    "waiting-finalization": "Opponent laps will be available after recording ends.",
    queued: "Opponent laps are queued for preparation.",
    building: "Preparing opponent laps…",
    failed: "Opponent lap preparation failed. Refresh status to check again.Refresh status",
    "ready-empty": "No recorded opponent laps",
    "not-recorded": "Opponent data was not recorded for this session",
    removed: "Opponent data was removed",
  });
});

test("a failed preparation offers one status refresh per click", async () => {
  const { user, catalogReads } = openComparison(catalogOf({ indexState: "failed" }));
  await shownState("failed");
  expect(catalogReads()).toBe(1);
  await user.click(screen.getByRole("button", { name: "Refresh status" }));
  await waitFor(() => expect(catalogReads()).toBe(2));
  await shownState("failed");
  expect(catalogReads()).toBe(2);
});

test("a lap that is still being processed says so and reads no opponents", async () => {
  const { catalogReads } = openComparison(catalogOf(), { lap: playerLap({ processing: { state: "processing", stage: "capture", error: null } }) });
  expect(await screen.findByText("Processing…")).toBeDefined();
  expect(usable()).toEqual([]);
  expect(catalogReads()).toBe(0);
});

test("a ready catalogue enables choosing, and a selection from an older revision is dropped", async () => {
  const catalog = catalogOf({ laps: [opponentLap("full")] });
  openComparison(catalog, { search: { opponentLap: "full", opponentRevision: "r0" } });
  await shownState("source-changed");
  expect(select("Driver").disabled).toBe(false);
  expect(select("Driver").value).toBe("");
  expect(compareButton().disabled).toBe(true);
});

test("comparing with a lap that is still queued says so and reads no telemetry", async () => {
  const lap = playerLap({ processing: { state: "queued", stage: "capture", error: null } });
  const { requests } = openComparison(catalogOf(), { lap, search: { reference: "player", carB: lap.carId, lapB: lap.id } });
  expect(await screen.findByText("Queued for processing…")).toBeDefined();
  expect(requests.filter((path) => path.startsWith("/api/laps/"))).toEqual([]);
});

test("exporting while comparing asks for the player lap with the chosen opponent lap, and shows a refusal", async () => {
  const catalog = catalogOf({ laps: [opponentLap("full", { mode: "timing-only" })] });
  const { user, exports } = openComparison(catalog, { search: { opponentLap: "full", opponentRevision: "r1" } });
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Export" });
  await waitFor(() => expect(button.disabled).toBe(false));
  await user.click(button);
  await screen.findByText("Export refused");
  expect(exports).toEqual([{ ids: "7", opponentLap: "full", opponentRevision: "r1" }]);
});

test("going back to the own laps forgets the chosen opponent lap", async () => {
  const catalog = catalogOf({ laps: [opponentLap("full", { mode: "timing-only" })] });
  const { user } = openComparison(catalog, { search: { view: "spectate", opponentLap: "full", opponentRevision: "r1" } });
  await screen.findByTestId("opponent-comparison");
  await user.click(screen.getByRole("button", { name: "My laps" }));
  expect(await screen.findByText("Select two laps above to compare")).toBeDefined();
  expect(screen.queryByTestId("opponent-comparison")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Opponents" }));
  await shownState("ready");
  expect(select("Driver").value).toBe("");
});

test("in German the opponent choice and the coverage of the chosen lap are labelled in German", async () => {
  overwriteGetLocale(() => "de");
  openComparison(catalogOf({ laps: [opponentLap("full", { mode: "timing-only" })] }), { search: { opponentLap: "full", opponentRevision: "r1" } });
  expect((await screen.findByTestId("opponent-comparison")).textContent).toContain("Vollständige Rundenabdeckung");
  expect(screen.getByRole<HTMLInputElement>("combobox", { name: "Fahrer" }).value).toBe("Controlled opponent");
  expect(screen.getByRole("combobox", { name: "Aufgezeichnete Gegnerrunde" })).toBeDefined();
});
