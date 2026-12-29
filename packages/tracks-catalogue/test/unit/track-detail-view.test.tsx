import { screen, testQueryClient, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getLocale, overwriteGetLocale } from "@raceiq/client-platform/runtime";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import type { ResolvedTrackGuide } from "@raceiq/shared/racing/tracks/guide/types";
import { TrackDetailRoute } from "../../ui/track/TrackDetailRoute";
import { desktopHalf, renderPages, serve, THREE_SESSIONS, trackInfo } from "../support/tracks-page";

const TRACKS = [trackInfo({ hasOutline: true }), trackInfo({ id: "3", variant: "Full Circuit", hasOutline: true }), trackInfo({ id: "7", name: "Elsewhere" })];
const LINE = [{ x: 0, z: 0 }, { x: 10, z: 10 }];
const Setups = () => null;
const GUIDE_PATH = "/api/track-guide/110";

const guideIn = (locale: "en" | "de"): ResolvedTrackGuide => {
  const text = locale === "de"
    ? { character: "Schnelle Strecke", type: "enge Rechtskurve (T1)", technique: "Brems spät", trap: "Zu frühes Gas" }
    : { character: "Fast circuit", type: "tight right (T1)", technique: "Brake late", trap: "Early throttle" };
  const { character, ...corner } = text;
  return { id: "fixture-ring", locale, character, corners: [{ label: "Paddock Hill Bend (1)", numbers: [1], priority: true, ...corner }] };
};

let restore = () => {};
let requests: ReturnType<typeof serve>["requests"] = [];
const activeLocale = getLocale;
beforeEach(() => localStorage.clear());
afterEach(() => {
  restore();
  overwriteGetLocale(activeLocale);
});

function openTrack(gameId: GameId, tab: string, lines: { raceLineSource: "game" | "generated"; generatedRaceLine: typeof LINE | null } = { raceLineSource: "generated", generatedRaceLine: LINE }, guide?: (query: URLSearchParams) => ResolvedTrackGuide, queryClient = testQueryClient()) {
  const answers: Record<string, unknown> = guide ? { [GUIDE_PATH]: guide } : {};
  for (const { id } of TRACKS) {
    answers[`/api/track-sectors/${id}`] = { segments: [], totalDist: 5000, source: "auto" };
    answers[`/api/track-sector-boundaries/${id}`] = { s1End: 0.3, s2End: 0.6 };
    answers[`/api/track-outline/${id}`] = LINE;
    answers[`/api/track-boundaries/${id}`] = { leftEdge: LINE, rightEdge: LINE, centerLine: LINE, pitLane: null, coordSystem: gameId, raceLine: LINE, ...lines };
    answers[`/api/tracks/${id}/all-laps`] = THREE_SESSIONS;
  }
  ({ requests, restore } = serve(answers));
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

const openGuide = (guide: (query: URLSearchParams) => ResolvedTrackGuide, queryClient = testQueryClient()) => openTrack("fm-2023", "info", undefined, guide, queryClient);
const guideByLocale = (query: URLSearchParams) => guideIn(query.get("locale") === "de" ? "de" : "en");
const guideLocales = () => requests.filter(({ path }) => path === GUIDE_PATH).map(({ query }) => query.get("locale"));

test("the guide is requested and shown in the app language, with the English corner name", async () => {
  overwriteGetLocale(() => "de");
  await openGuide(guideByLocale);
  expect((await screen.findByText("Schnelle Strecke")).lang).toBe("de");
  expect(guideLocales()).toEqual(["de"]);
  expect(screen.getByText("Paddock Hill Bend (1)").lang).toBe("en");
  for (const text of ["enge Rechtskurve (T1)", "Brems spät", "Zu frühes Gas"]) expect(screen.getByText(text).lang).toBe("de");
  expect(screen.getByText("Falle:").lang).toBe("");
});

test("changing the app language replaces the guide of the previous language, and changing back shows it again", async () => {
  const queryClient = testQueryClient();
  overwriteGetLocale(() => "en");
  const english = await openGuide(guideByLocale, queryClient);
  await screen.findByText("Fast circuit");
  english.unmount();

  overwriteGetLocale(() => "de");
  const german = await openGuide(guideByLocale, queryClient);
  await screen.findByText("Schnelle Strecke");
  expect(screen.queryByText("Fast circuit")).toBeNull();
  expect(guideLocales()).toEqual(["de"]);
  german.unmount();

  overwriteGetLocale(() => "en");
  await openGuide(guideByLocale, queryClient);
  await screen.findByText("Fast circuit");
  expect(screen.queryByText("Schnelle Strecke")).toBeNull();
});

test("a guide without a translation is shown in English and marked as English", async () => {
  overwriteGetLocale(() => "de");
  await openGuide(() => guideIn("en"));
  for (const text of ["Fast circuit", "tight right (T1)", "Brake late", "Early throttle"]) expect((await screen.findByText(text)).lang).toBe("en");
  expect(guideLocales()).toEqual(["de"]);
});
