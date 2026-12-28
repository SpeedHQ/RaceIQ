import { screen, testQueryClient, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { TrackDetailRoute } from "../../ui/track/TrackDetailRoute";
import { desktopHalf, renderPages, serve, THREE_SESSIONS, trackInfo } from "../support/tracks-page";

const TRACKS = [trackInfo({ hasOutline: true }), trackInfo({ id: "3", variant: "Full Circuit", hasOutline: true }), trackInfo({ id: "7", name: "Elsewhere" })];
const LINE = [{ x: 0, z: 0 }, { x: 10, z: 10 }];
const Setups = () => null;

let restore = () => {};
beforeEach(() => localStorage.clear());
afterEach(() => restore());

function openTrack(gameId: GameId, tab: string, lines: { raceLineSource: "game" | "generated"; generatedRaceLine: typeof LINE | null } = { raceLineSource: "generated", generatedRaceLine: LINE }) {
  const answers: Record<string, unknown> = {};
  for (const { id } of TRACKS) {
    answers[`/api/track-sectors/${id}`] = { segments: [], totalDist: 5000, source: "auto" };
    answers[`/api/track-sector-boundaries/${id}`] = { s1End: 0.3, s2End: 0.6 };
    answers[`/api/track-outline/${id}`] = LINE;
    answers[`/api/track-boundaries/${id}`] = { leftEdge: LINE, rightEdge: LINE, centerLine: LINE, pitLane: null, coordSystem: gameId, raceLine: LINE, ...lines };
    answers[`/api/tracks/${id}/all-laps`] = THREE_SESSIONS;
  }
  ({ restore } = serve(answers));
  const queryClient = testQueryClient();
  queryClient.setQueryData(["tracks", gameId], TRACKS);
  const prefix = getGame(gameId).routePrefix;
  const page = (name: string) => () => <TrackDetailRoute tab={name} SetupSettingsPanel={Setups} />;
  return renderPages(gameId, `/${prefix}/tracks/110${tab === "info" ? "" : `/${tab}`}`, {
    [`${prefix}/tracks/$trackId`]: page("info"),
    [`${prefix}/tracks/$trackId/laps`]: page("laps"),
  }, queryClient);
}

const lineToggle = () => document.querySelector("[data-track-racing-line-toggle]");
const lineSource = (source: string) => document.querySelector<HTMLElement>(`[data-track-racing-line-source="${source}"]`);
const pressed = (element: Element | null) => element?.getAttribute("aria-pressed");

test("the racing line source is remembered, and hiding the line hides the choice", async () => {
  const lines = { raceLineSource: "game" as const, generatedRaceLine: LINE };
  const first = await openTrack("acc", "info", lines);
  await waitFor(() => expect(pressed(lineSource("game"))).toBe("true"));
  expect(pressed(lineToggle())).toBe("true");
  await first.user.click(lineSource("generated")!);
  expect([pressed(lineSource("game")), pressed(lineSource("generated"))]).toEqual(["false", "true"]);
  first.unmount();

  const reopened = await openTrack("acc", "info", lines);
  await waitFor(() => expect(pressed(lineSource("generated"))).toBe("true"));
  await reopened.user.click(lineToggle()!);
  expect(pressed(lineToggle())).toBe("false");
  expect([lineSource("game"), lineSource("generated")]).toEqual([null, null]);
  reopened.unmount();

  await openTrack("acc", "info", lines);
  await waitFor(() => expect(pressed(lineToggle())).toBe("false"));
});

test("a track with only a generated line offers the toggle without a source choice", async () => {
  await openTrack("f1-2025", "info");
  await waitFor(() => expect(pressed(lineToggle())).toBe("true"));
  expect([lineSource("game"), lineSource("generated")]).toEqual([null, null]);
});

test("each tab has its own address, and the map button switches between segments and sectors", async () => {
  const { user, router } = await openTrack("fm-2023", "info");
  await user.click(await screen.findByRole("button", { name: "Segments" }));
  expect(screen.getByRole("button", { name: "Sectors" })).toBeDefined();
  await user.click(await screen.findByRole("tab", { name: "Laps (9)" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/fm23/tracks/110/laps"));
  await user.click(await screen.findByRole("tab", { name: "Info" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/fm23/tracks/110"));
});

test("switching layout keeps the tab and drops the lap selection of the previous layout", async () => {
  const { container, user, router } = await openTrack("fm-2023", "laps");
  await screen.findByTestId("track-lap-302");
  const selected = () => within(within(desktopHalf(container)).getByTestId("track-lap-302")).getByRole<HTMLInputElement>("checkbox").checked;
  await user.click(within(screen.getByTestId("track-lap-302")).getByRole("checkbox"));
  expect(selected()).toBe(true);
  await user.click(screen.getByRole("combobox", { name: "Layout" }));
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["GP", "Full Circuit"]);
  await user.click(screen.getByRole("option", { name: "Full Circuit" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/fm23/tracks/3/laps"));
  await screen.findByTestId("track-lap-302");
  expect(selected()).toBe(false);
  expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();
});
