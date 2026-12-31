import { act, answerRequests, fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { PitEstimatePage, StrategyEstimatesClearedMessage } from "@raceiq/shared/racing/live/strategy";
import { StrategyHistory } from "../../ui/StrategyHistory";
import { catalog, failure, ownSession, renderRouted } from "../support/planner-ui";
import { estimate } from "../support/strategy-ui";

afterEach(() => { mock.restore(); });

/** Serves two pages of estimates per session: the newest page links to an older one. */
function serveHistory({ sessions = [7, 8], gameId = "fm-2023" as GameId, page = (sessionId: number, before: string | null): PitEstimatePage | Response => ({
  estimates: [estimate(`${sessionId}-${before ?? "newest"}`, { sessionId, gameId })], nextCursor: before ? null : "older",
}) } = {}) {
  const state = { sessions, page };
  const calls = answerRequests({
    "GET /api/sessions": () => state.sessions.map((id) => ownSession(id, { gameId, createdAt: `2026-01-0${id - 6}T00:00:00.000Z` })),
    "GET /api/cars": catalog.cars,
    "GET /api/tracks": catalog.tracks,
    ...Object.fromEntries(sessions.flatMap((id) => [
      [`GET /api/sessions/${id}/stints`, { stints: [] }],
      [`GET /api/sessions/${id}/pit-estimates`, ({ search }: { search: URLSearchParams }) => state.page(id, search.get("before"))],
      [`DELETE /api/sessions/${id}/pit-estimates`, { cleared: 1 }],
    ])),
  });
  return { state, clears: () => calls.filter(({ method }) => method === "DELETE").map(({ path, search, body }) => ({ path, before: search.get("before"), body })) };
}
const shown = () => [...document.querySelectorAll("[data-estimate-id]")].map((entry) => entry.getAttribute("data-estimate-id"));
const button = (name: string) => screen.getByRole("button", { name });
async function openOlderPage() {
  fireEvent.click(await screen.findByRole("button", { name: "Older estimates" }));
  await waitFor(() => expect(shown()).toEqual(["7-older"]));
  expect(button("Recent pit estimates")).toBeTruthy();
}
const cleared = (message: Partial<StrategyEstimatesClearedMessage>) => act(() => {
  window.dispatchEvent(new CustomEvent("raceiq-strategy-estimates-cleared", { detail: { type: "strategy-estimates-cleared", gameId: "fm-2023", sessionId: 7, driverKey: "local-player", ...message } }));
});

test("an estimate reads as clock time and translated copy, never raw keys", async () => {
  serveHistory();
  renderRouted(<StrategyHistory gameId="fm-2023" currentSessionId={7} defaultDriverKey="local-player" />);
  await waitFor(() => expect(shown()).toEqual(["7-newest"]));
  const text = document.querySelector("[data-estimate-id]")!.textContent!;
  expect(text).toContain("Projected at 1:02:05 session time");
  for (const raw of [/\b[a-z]+_[a-z0-9_]+\b/, /current-stint|consider-change|not-indicated|consider-refuel|unknown-setup-key|no-current-samples/, /\b\d+\.\d+\.\d+\b/]) expect(text).not.toMatch(raw);
});

test("an estimate links to the session and stint its rate came from", async () => {
  const record = estimate("7-newest");
  serveHistory({ page: () => ({
    estimates: [{ ...record, baseline: { ...record.baseline!, evidence: [{ metric: "fuel", sessionId: 5, stintId: "5:local player:1", eligibleLaps: 3, endedAt: "2026-01-01T00:00:00.000Z" }] } }], nextCursor: null,
  }) });
  renderRouted(<StrategyHistory gameId="fm-2023" currentSessionId={7} defaultDriverKey="local-player" />);
  await waitFor(() => expect(shown()).toEqual(["7-newest"]));
  const [link] = document.querySelectorAll<HTMLAnchorElement>("[data-estimate-id] a");
  const { pathname, hash } = new URL(link!.href, "http://localhost");
  expect(pathname).toBe("/fm23/sessions/5/analyse/debrief");
  expect(decodeURIComponent(hash)).toBe("#stint-5:local player:1");
});

test("F1 hides a fuel-limited pit lap and every refuel suggestion", async () => {
  serveHistory({ gameId: "f1-2025" });
  renderRouted(<StrategyHistory gameId="f1-2025" currentSessionId={7} defaultDriverKey="local-player" />);
  await waitFor(() => expect(shown()).toEqual(["7-newest"]));
  const text = document.querySelector("[data-estimate-id]")!.textContent!;
  expect(text).toContain("Pit lap unavailable");
  expect(text).not.toMatch(/refuel|4\.0 laps|1:02:05/i);
});

test("a deleted session gives way to the live session's first page", async () => {
  const { state } = serveHistory();
  const { queryClient } = renderRouted(<StrategyHistory gameId="fm-2023" currentSessionId={8} defaultDriverKey="local-player" />);
  const picker = (await screen.findAllByRole<HTMLSelectElement>("combobox"))[0]!;
  expect(picker.value).toBe("8");
  fireEvent.change(picker, { target: { value: "7" } });
  await openOlderPage();
  state.sessions = [8];
  await act(() => queryClient.invalidateQueries({ queryKey: ["sessions"] }));
  await waitFor(() => expect(shown()).toEqual(["8-newest"]));
  expect(picker.value).toBe("8");
  expect(screen.queryByRole("button", { name: "Recent pit estimates" })).toBeNull();
});

test("only a clear of the shown session and driver returns an older page to the newest", async () => {
  serveHistory();
  renderRouted(<StrategyHistory gameId="fm-2023" currentSessionId={7} defaultDriverKey="local-player" />);
  await openOlderPage();
  cleared({ sessionId: 8 });
  cleared({ driverKey: "someone-else" });
  expect(shown()).toEqual(["7-older"]);
  cleared({});
  await waitFor(() => expect(shown()).toEqual(["7-newest"]));
});

test("a page the server no longer knows returns to the newest page", async () => {
  const { state } = serveHistory();
  const { queryClient } = renderRouted(<StrategyHistory gameId="fm-2023" currentSessionId={7} defaultDriverKey="local-player" />);
  await openOlderPage();
  state.page = (sessionId, before) => before ? failure(400) : { estimates: [estimate(`${sessionId}-fresh`)], nextCursor: null };
  await act(() => queryClient.invalidateQueries({ queryKey: ["strategy-estimates"] }));
  await waitFor(() => expect(shown()).toEqual(["7-fresh"]));
});

test("clearing asks first, then clears only the chosen driver", async () => {
  const { clears } = serveHistory();
  renderRouted(<StrategyHistory gameId="fm-2023" currentSessionId={7} defaultDriverKey="local-player" />);
  await openOlderPage();
  fireEvent.click(button("Clear this driver's estimate history"));
  expect(clears()).toEqual([]);
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(shown()).toEqual(["7-newest"]));
  expect(clears()).toEqual([{ path: "/api/sessions/7/pit-estimates", before: null, body: { driverKey: "local-player" } }]);
});
