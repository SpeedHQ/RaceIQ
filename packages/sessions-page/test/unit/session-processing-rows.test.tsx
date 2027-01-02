import { answerRequests, renderWithQueries, screen, within } from "@raceiq/test-dom";
import type { ReactNode } from "react";
import { afterEach, expect, mock, test } from "bun:test";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import type { LapMeta, ProcessingMetadata, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from "@tanstack/react-router";
import { SessionLapTable } from "../../ui/SessionLapTable";
import { SessionList } from "../../ui/SessionList";

const STATES = {
  ready: { state: "ready", stage: null, error: null },
  queued: { state: "queued", stage: "capture", error: null },
  processing: { state: "processing", stage: "capture", error: null },
  failed: { state: "failed", stage: "capture", error: "disk full" },
} as Record<string, ProcessingMetadata>;
const createdAt = "2026-11-11T12:00:00Z";
const session = (id: number, processing: ProcessingMetadata) => ({ id, createdAt, carId: "car", trackId: "track", gameId: "lmu", lapCount: 1, bestLapTime: 90, processing }) as SessionMeta;
const lap = (id: number, processing: ProcessingMetadata) => ({ id, sessionId: 1, lapNumber: id, lapTime: 90 + id, isValid: true, createdAt, carId: "car", trackId: "track", processing }) as LapMeta;
const noop = () => undefined;

afterEach(() => mock.restore());

function open(content: ReactNode) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: ["/"] }) });
  return renderWithQueries(<RouterContextProvider router={router as never}><GameRouteProvider value="lmu">{content}</GameRouteProvider></RouterContextProvider>);
}

const lapTable = (refreshProcessingStatus: () => void = noop) =>
  ({ sectorCount: 0, lapSortKey: "lap", lapSortDir: "asc", toggleLapSort: noop, selectedLaps: new Set<number>(), toggleLapSelection: noop, refreshProcessingStatus }) as const;

test("a session opens and can be analysed only once its processing is ready", async () => {
  const toggleExpand = mock((_id: number) => {});
  const analyseSession = mock((_session: SessionMeta) => {});
  const refresh = mock(noop);
  const names = Object.keys(STATES);
  const { container, user } = open(
    <SessionList
      rows={names.map((name, index) => ({ kind: "session", session: session(index + 1, STATES[name]!) }))} lapsBySession={new Map()} records={new Map()} names={{ trackNames: {}, carNames: {} }}
      isLoading={false} sessionsError={false} gameId="lmu" empty={{ message: "Empty", clearFilters: null }} sortKey="date" sortDir="asc" toggleSort={noop}
      expandedSessions={new Set([2, 3, 4])} toggleExpand={toggleExpand} selectedSessions={new Set()} setSelectedSessions={noop} toggleSessionSelection={noop} setSelectedLaps={noop}
      lapTable={lapTable(refresh)} saveSessionNotes={noop} analyseSession={analyseSession}
    />,
  );
  const rows = names.map((_, index) => container.querySelector<HTMLElement>(`[data-session-row="${index + 1}"]`)!);
  const status = (row: HTMLElement) => (within(row).queryByRole("status") ?? within(row).queryByRole("alert"))?.textContent ?? "";
  expect(rows.map((row) => [row.getAttribute("aria-disabled"), row.getAttribute("aria-busy"), row.dataset.state ?? null])).toEqual([[null, null, null], ["true", "true", null], ["true", "true", null], ["true", null, null]]);
  expect(status(rows[1]!)).toContain("Queued for processing…");
  expect(status(rows[2]!)).toContain("Processing laps");
  expect(status(rows[3]!)).toContain("Processing failed: disk full");

  for (const row of rows) await user.click(row);
  expect(toggleExpand.mock.calls).toEqual([[1]]);
  for (const button of screen.getAllByRole("button", { name: "Analyse Session" })) await user.click(button);
  expect(analyseSession.mock.calls.map(([opened]) => opened.id)).toEqual([1]);
  await user.click(screen.getByRole("button", { name: "Refresh status" }));
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("a lap can be replayed only once its processing is ready", () => {
  const names = Object.keys(STATES);
  answerRequests({ "GET /api/sessions/1/result": { sessionType: "race", classification: "unknown", events: [] } });
  open(<SessionLapTable session={session(1, STATES.ready!)} laps={names.map((name, index) => lap(index + 1, STATES[name]!))} {...lapTable()} />);
  const rows = screen.getAllByRole("row").slice(1);
  expect(rows.map((row) => within(row).getByRole<HTMLButtonElement>("button", { name: "Replay" }).disabled)).toEqual([false, true, true, true]);
  expect(rows.map((row) => row.getAttribute("aria-busy"))).toEqual([null, "true", "true", null]);
});
