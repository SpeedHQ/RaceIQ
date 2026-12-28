import { renderWithQueries, screen, within } from "@raceiq/test-dom";
import { expect, mock, test } from "bun:test";
import type { OpponentLapCatalog, OpponentLapSummary } from "@raceiq/lap-replay-contracts";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from "@tanstack/react-router";
import { useState } from "react";
import { SessionOpponentTable } from "../../ui/SessionOpponentTable";

const lap = (opponentLapId: string, extra: Partial<OpponentLapSummary> = {}) =>
  ({ opponentLapId, lapNumber: 3, coverage: "partial", validity: "unknown", lapTime: { state: "missing", value: null }, sectors: [], comparableSemanticIds: ["motion.speed"], mode: "telemetry", reasons: [], ...extra }) as unknown as OpponentLapSummary;
const driver = (vehicleId: number, driverName: string, lapIds: string[]) => ({ opponentSessionId: `v${vehicleId}`, sessionKey: "race", vehicleId, incarnation: 1, driverName, carName: "Ferrari 499P", className: "HYPERCAR", lapIds });
const catalog = {
  playerLapId: 7, sourceRevision: "r1", opponentRetention: "retained", opponentAvailability: "complete", indexState: "ready",
  sessions: [driver(16, "Monsieur PTITRAIN", ["a", "b"]), driver(17, "cleverson santos", ["c"]), driver(18, "No laps", [])],
  laps: [lap("a"), lap("b", { mode: "unavailable", comparableSemanticIds: [], lapNumber: 4 }), lap("c", { mode: "timing-only" })],
} as unknown as OpponentLapCatalog;
const session = { id: 3, trackId: "bahrain", carId: "499p", gameId: "lmu", bestLapTime: 95 } as SessionMeta;

function openTable(rememberPosition = () => {}) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: ["/lmu/sessions"] }) });
  function Table() {
    const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
    const toggle = (id: string) => setOpen((current) => new Set(current.has(id) ? [] : [id]));
    return <SessionOpponentTable session={session} laps={[]} playerLapId={7} catalog={catalog} expandedOpponents={open} toggleOpponent={toggle} rememberPosition={rememberPosition} />;
  }
  return { router, ...renderWithQueries(<RouterContextProvider router={router as never}><Table /></RouterContextProvider>) };
}

test("each opponent is one closed row that opens its own laps, without times when none were recorded", async () => {
  const { user, container } = openTable();
  const rows = screen.getAllByTestId("opponent-session");
  expect(rows.map((row) => row.querySelector("strong")!.textContent)).toEqual(["Monsieur PTITRAIN", "cleverson santos", "No laps"]);
  expect(container.querySelectorAll("[data-opponent-time], [data-opponent-player]")).toHaveLength(0);
  expect(within(rows[2]!).getByRole<HTMLButtonElement>("button").disabled).toBe(true);
  const toggle = within(rows[1]!).getByRole("button", { name: "1 lap cleverson santos" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  toggle.focus();
  await user.keyboard("{Enter}");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getAllByTestId("opponent-lap").map((row) => row.dataset.opponentLapId)).toEqual(["c"]);
  expect(screen.getByTestId("opponent-lap").textContent).toContain("Partial lap coverage");
});

test("a recorded lap replays, a timed lap only compares, and a lap without data offers neither", async () => {
  const { user } = openTable();
  await user.click(screen.getByRole("button", { name: "2 laps Monsieur PTITRAIN" }));
  const actions = () => screen.getAllByTestId("opponent-lap").map((row) => within(row).queryAllByRole("button").map((button) => button.textContent));
  expect(actions()).toEqual([["Compare", "Replay"], []]);
  await user.click(screen.getByRole("button", { name: "1 lap cleverson santos" }));
  expect(actions()).toEqual([["Compare"]]);
});

test("replay and compare open the chosen opponent lap against the player's lap", async () => {
  const rememberPosition = mock(() => {});
  const { user, router } = openTable(rememberPosition);
  await user.click(screen.getByRole("button", { name: "2 laps Monsieur PTITRAIN" }));
  await user.click(screen.getByRole("button", { name: "Replay Monsieur PTITRAIN 3" }));
  expect(router.history.location.pathname).toBe("/lmu/sessions/3/replay/7");
  expect(router.latestLocation.search).toEqual({ opponentLap: "a", opponentRevision: "r1" } as never);
  expect(rememberPosition).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Compare Monsieur PTITRAIN 3" }));
  expect(router.latestLocation.pathname).toBe("/lmu/compare");
  expect(router.latestLocation.search).toEqual({ track: "bahrain", carA: "499p", lapA: 7, reference: "opponent", opponentLap: "a", opponentRevision: "r1" } as never);
});
