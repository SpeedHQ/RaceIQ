import { render, screen, within } from "@raceiq/test-dom";
import { expect, mock, test } from "bun:test";
import type { DriverTrait, DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";
import { CareerRecord } from "../../src/components/driver/CareerRecord";
import { DriverProfileView, type DriverProfileViewProps } from "../../src/components/driver/DriverProfileView";
import { renderPage } from "../support/app-page";
import { driverOverview, finding, NO_PACE, paceWeeks, trait, traitWeeks, withTraits } from "../support/driver-overview";

const noop = () => undefined;

function viewProps(overrides: Partial<DriverProfileViewProps> = {}): DriverProfileViewProps {
  return {
    gameName: "F1 25", gameRoute: "/f125", overview: driverOverview(), overviewFailed: false, onRetryOverview: noop, chosen: "braking", onChoose: noop, onOpenLaps: noop,
    formatDistance: (meters) => `${meters} m`,
    backfill: { running: false, processed: 0, failed: false, onStart: noop },
    ai: { plan: null, grounded: false, planDate: null, runError: null, loadFailed: false, onRetry: noop, refreshing: false, canRefresh: true, onRefresh: noop },
    details: { open: false, onOpenChange: noop, fingerprint: null, failed: false, onRetry: noop, corners: { status: null, analysis: null, unavailable: false, recording: false, starting: false, loadFailed: false, onStart: noop, onRetry: noop }, runHistory: [] },
    ...overrides,
  };
}

const show = (overrides: Partial<DriverProfileViewProps> = {}) => {
  const props = viewProps(overrides);
  return renderPage(() => <DriverProfileView {...props} />, { path: "/f125/driver", gameId: "f1-2025" });
};
const showTrait = (changed: DriverTrait) => show({ overview: driverOverview({ traits: withTraits(changed) }), chosen: changed.id });
const card = (heading: string) => within(screen.getByRole("heading", { name: heading }).closest("section")!);
const page = (id: DriverTraitId) => document.querySelector<HTMLElement>(`[data-trait="${id}"]`)!;
const habit = (name: string) => within(screen.getByRole("heading", { name, level: 3 }).closest("li")!);
const labels = () => within(screen.getByRole("group", { name: "Style fingerprint" })).getAllByRole<HTMLButtonElement>("button");
const corners = (testId: string) => screen.queryByTestId(testId)?.getAttribute("points")?.split(" ").length;
const count = (root: HTMLElement, selector: string) => root.querySelectorAll(selector).length;

test("the career record shows laps, circuits, wheel time and distance", () => {
  const view = render(<CareerRecord career={driverOverview().career} formatDistance={(meters) => `${meters / 1000} km`} />);
  const total = (label: string) => screen.getByText(label).nextElementSibling?.textContent;
  expect([total("laps recorded"), total("circuits learned"), total("wheel time"), total("distance driven")]).toEqual(["1,284", "18", "2 h 5 min", "6410 km"]);
  view.rerender(<CareerRecord career={{ ...driverOverview().career, distanceMeters: null }} formatDistance={() => "0 km"} />);
  expect(total("distance driven")).toBe("Unavailable");
});

test("sessions that are not counted yet are announced", () => {
  const { career } = driverOverview();
  const view = render(<CareerRecord career={{ ...career, pendingSessions: 2 }} formatDistance={String} />);
  expect(screen.getByText("Still updating: 2 sessions not yet counted.")).toBeDefined();
  view.rerender(<CareerRecord career={career} formatDistance={String} />);
  expect(screen.queryByText(/Still updating/)).toBeNull();
});

test("strength shows its change and next shows what lowers it", async () => {
  await show({ overview: driverOverview({ strength: "throttle", next: "tyre-management", traits: withTraits(trait("throttle", 100, 50), trait("tyre-management", 20, 100, { findings: [
    finding("driving-counter-steer", 9, 10, { affectsScore: false }), finding("driving-understeer-scrub", 80, 100),
  ] })) }) });
  const block = (name: string) => screen.getByRole("heading", { name }).parentElement!.textContent;
  expect(block("Strength")).toBe("StrengthThrottle application100Up 50 points on the previous 90 days");
  expect(block("Next")).toBe("NextTyre management20Understeer scrub: 80 of 100 laps");
});

test("all six categories are buttons in trait order, named with their score or the reason it is missing", async () => {
  const onChoose = mock((_: DriverTraitId) => undefined);
  const { user } = await show({ onChoose, overview: driverOverview({ traits: [
    trait("braking", 80, 84), trait("trail-braking", 75, 75), trait("throttle", 70, 50), trait("consistency", 50),
    trait("tyre-management", null, null, { unavailableReason: "not-analysed" }), trait("racecraft", null, null, { unavailableReason: "unsupported-by-game" }),
  ] }) });
  expect(labels().map((button) => button.getAttribute("aria-label"))).toEqual([
    "Braking: 80, down 4", "Trail braking: 75, no change", "Throttle application: 70, up 20", "Consistency: 50, New",
    "Tyre management: not measured, laps not analysed yet", "Racecraft: not measured, not supported by this game",
  ]);
  expect(labels().map((button) => button.getAttribute("aria-pressed"))).toEqual(["true", "false", "false", "false", "false", "false"]);
  expect(labels()[5]!.textContent).toContain("Not in this game");
  labels()[5]!.focus();
  await user.keyboard("{Enter}");
  labels()[1]!.focus();
  await user.keyboard(" ");
  expect(onChoose.mock.calls).toEqual([["racecraft"], ["trail-braking"]]);
});

test("the drawing joins measured traits, and the earlier outline needs an earlier score for each of them", async () => {
  const full = await show();
  expect([corners("driver-fingerprint-current"), corners("driver-fingerprint-previous")]).toEqual([6, 6]);
  full.unmount();
  const five = await show({ overview: driverOverview({ traits: withTraits(trait("racecraft", null), trait("trail-braking", 75)) }) });
  expect([corners("driver-fingerprint-current"), corners("driver-fingerprint-previous")]).toEqual([5, undefined]);
  five.unmount();
  await show({ overview: driverOverview({ traits: withTraits(trait("racecraft", null), trait("trail-braking", null), trait("consistency", null), trait("tyre-management", null)) }) });
  expect(corners("driver-fingerprint-current")).toBeUndefined();
  expect(labels()).toHaveLength(6);
});

test("only the chosen category can be reached, while the others keep their place", async () => {
  await showTrait(trait("throttle", 70, 60, { findings: [finding("tire-spin", 5, 20)] }));
  expect(page("throttle").hasAttribute("inert")).toBe(false);
  for (const id of ["braking", "trail-braking", "consistency", "tyre-management", "racecraft"] as const) {
    expect(page(id).hasAttribute("inert")).toBe(true);
    expect(page(id).getAttribute("aria-hidden")).toBe("true");
  }
});

test("three findings are explained in the server's order and the rest are single lines", async () => {
  await showTrait(trait("braking", 61, 55, { findings: [
    finding("driving-coasting", 48, 104), finding("tire-lockup", 10, 104), finding("driving-brake-drag", 5, 104),
    finding("driving-downshift-over-rev", 9, 104, { affectsScore: false }), finding("driving-abs-activation", 104, 104, { affectsScore: false, judged: false }),
  ] }));
  const habits = within(screen.getByRole("list", { name: "What to change" }));
  expect(habits.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["Coasting", "Wheel lockup", "Brake drag"]);
  expect(within(screen.getByRole("list", { name: "Also found" })).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Aggressive downshifts: 9 of 100 laps", "ABS activation: 100 of 100 laps"]);
});

test("a judged habit says how often, how it changed, what it costs and when it is solved", async () => {
  await showTrait(trait("braking", 61, 55, { findings: [finding("driving-coasting", 48, 104, {
    previous: { affected: 51, checked: 88 }, medianTimeLossS: 0.18, stint: { early: { affected: 27, checked: 40 }, later: { affected: 21, checked: 64 } },
  })] }));
  const coasting = habit("Coasting");
  expect(coasting.getByText("46 of 100 laps")).toBeDefined();
  expect(coasting.getByText("Down from 58 of 100 laps").className).toContain("nominal");
  expect(coasting.getByText("0.18 s lost per affected lap")).toBeDefined();
  expect(coasting.getByText("First 4 laps 68 of 100, later 33")).toBeDefined();
  expect(coasting.getByText("Fewer than 46 of 100 laps, and a score above 61.")).toBeDefined();
  expect(coasting.queryByText("Does not change the score")).toBeNull();
  expect(coasting.getByRole("link", { name: "See an example lap: Coasting" }).getAttribute("href")).toBe("/f125/sessions/212/replay/4821");
});

test("few laps are counted plainly and nothing the server left out is shown", async () => {
  await showTrait(trait("braking", null, null, { samplesNeeded: 4, findings: [finding("driving-coasting", 3, 6)] }));
  const coasting = habit("Coasting");
  expect(coasting.getByText("3 of 6 laps")).toBeDefined();
  expect(coasting.getByText("Fewer than 3 of 6 laps.")).toBeDefined();
  expect(coasting.queryByText(/before|from|lost per|First 4/)).toBeNull();
  expect(within(page("braking")).getByText("Drive 4 more laps to see this.")).toBeDefined();
});

test("a rare finding never reads as none, and one that is new compares with zero", async () => {
  await showTrait(trait("braking", 99, 99, { findings: [finding("tire-lockup", 1, 400, { previous: { affected: 0, checked: 300 } })] }));
  expect(habit("Wheel lockup").getByText("1 of 400 laps")).toBeDefined();
  expect(habit("Wheel lockup").getByText("Up from 0 of 100 laps").className).toContain("critical");
});

test.each([
  ["one lap", finding("driving-coasting", 1, 1), null, "None of your next 5 laps."],
  ["every lap", finding("driving-coasting", 100, 100), 61, "None of your next 5 laps, and a score above 61."],
  ["one in many laps", finding("driving-coasting", 1, 400), 99, "None of your next 5 laps, and a score above 99."],
  ["two laps of six", finding("driving-coasting", 2, 6), null, "Fewer than 2 of 6 laps."],
] as const)("%s sets a target that can be reached", async (_, found, score, text) => {
  await showTrait(trait("braking", score, null, { findings: [found] }));
  expect(habit("Coasting").getByText(text)).toBeDefined();
});

test("one lost race asks for races, not laps", async () => {
  await showTrait(trait("racecraft", null, null, { findings: [finding("score-racecraft", 1, 1, { unit: "races", example: { sessionId: 9, lapId: null } })] }));
  expect(habit("Places lost in races").getByText("None of your next 5 races.")).toBeDefined();
});

test("a finding that is no mistake has no good or bad colour and no target to go below", async () => {
  const view = await showTrait(trait("trail-braking", 71, 66, { findings: [finding("score-trail-braking", 29, 100, { unit: "braking-zones", judged: false, previous: { affected: 34, checked: 100 } })] }));
  const early = habit("Off the brake before turn-in");
  expect(early.getByText("29 of 100 braking zones")).toBeDefined();
  expect(early.getByText("Down from 34 of 100 braking zones").className).toContain("muted");
  expect(early.queryByText(/Fewer than/)).toBeNull();
  view.unmount();

  await showTrait(trait("braking", 90, 90, { findings: [finding("driving-abs-activation", 60, 100, { affectsScore: false, judged: false })] }));
  const abs = habit("ABS activation");
  expect(abs.getByText("Does not change the score")).toBeDefined();
  expect(abs.getAllByRole("heading", { level: 4 }).map((heading) => heading.textContent)).toEqual(["How often", "Practise"]);
});

test("the lap time spread sets a target from the driver's own spread, and sessions and races open as a whole", async () => {
  const view = await showTrait(trait("consistency", 65, 60, { findings: [{ id: "score-consistency", kind: "spread", affectsScore: true, judged: true, currentS: 0.4, previousS: 0.5, example: { sessionId: 7, lapId: null } }] }));
  const spread = habit("Lap time spread");
  expect(spread.getByText("0.40 s between clean laps")).toBeDefined();
  expect(spread.getByText("Down from 0.50 s")).toBeDefined();
  expect(spread.getByText(/Lap times within 0.36 s of your average/)).toBeDefined();
  expect(spread.getByText("The spread drops below 0.40 s and your score goes above 65.")).toBeDefined();
  expect(spread.getByRole("link", { name: "See an example session: Lap time spread" }).getAttribute("href")).toBe("/f125/sessions/7/analyse");
  view.unmount();

  await showTrait(trait("racecraft", 50, null, { findings: [finding("score-racecraft", 3, 6, { unit: "races", example: { sessionId: 9, lapId: null } })] }));
  expect(habit("Places lost in races").getByText("3 of 6 races")).toBeDefined();
  expect(habit("Places lost in races").getByRole("link", { name: "See an example race: Places lost in races" }).getAttribute("href")).toBe("/f125/sessions/9/analyse");
});

test("a week without a score is a gap the line never crosses", async () => {
  await showTrait(trait("braking", 60, 60, { weeks: traitWeeks({ 3: 50, 4: 55, 6: 60, 9: 58, 10: 61, 11: 64 }) }));
  expect(count(page("braking"), "svg circle")).toBe(6);
  expect(count(page("braking"), "svg line")).toBe(3);
  expect(within(page("braking")).getByText(/^6 weeks with a score\. Latest, week of .+: 64\.$/)).toBeDefined();
});

test("one scored week is a point, and no scored week is an empty chart that says so", async () => {
  const one = await showTrait(trait("braking", 60, null, { weeks: traitWeeks({ 25: 60 }) }));
  expect([count(page("braking"), "svg circle"), count(page("braking"), "svg line")]).toEqual([1, 0]);
  one.unmount();
  for (const [id, text] of [["braking", "No week has 10 laps yet."], ["consistency", "No week has a session with 3 clean laps yet."], ["racecraft", "No week has 5 races yet."]] as const) {
    const view = await showTrait(trait(id, 60, null, { weeks: traitWeeks() }));
    expect(within(page(id)).getByText(text)).toBeDefined();
    view.unmount();
  }
});

test("one week of pace is read out as one week", async () => {
  await show({ overview: driverOverview({ pace: { ...NO_PACE, weeks: paceWeeks({ 25: 1.4 }) } }) });
  expect(card("Pace trend").getByText(/^One week with laps\. Week of .+: median 1\.4% off your best\.$/)).toBeDefined();
});

test("the pace line stops at an empty week and puts the fastest week on top", async () => {
  await show({ overview: driverOverview({ pace: { ...NO_PACE, weeks: paceWeeks({ 1: 2, 2: 1, 5: 1.5 }) } }) });
  const section = screen.getByRole("heading", { name: "Pace trend" }).closest("section")!;
  expect(count(section, "svg line")).toBe(1);
  expect([...section.querySelectorAll("svg circle")].map((circle) => circle.getAttribute("cy"))).toEqual(["100%", "0%", "50%"]);
});

test.each([
  ["not analysed", { unavailableReason: "not-analysed" }, "Analyse your laps to see this."],
  ["one lap short", { samplesNeeded: 1 }, "Drive 1 more lap to see this."],
] as const)("a category without a score because it is %s says what to do", async (_, overrides, text) => {
  await showTrait(trait("braking", null, null, overrides));
  expect(within(page("braking")).getByText(text)).toBeDefined();
  expect(within(page("braking")).getByText("What to change shows here.")).toBeDefined();
});

test("a category the game cannot measure never asks for more driving", async () => {
  await showTrait(trait("racecraft", null, null, { unavailableReason: "unsupported-by-game" }));
  const text = page("racecraft").textContent!;
  expect(text).toContain("F1 25 does not send grid positions");
  expect(text).not.toMatch(/Drive|Finish \d|Practise|Target|Analyse/);
});

test("measured without findings reads as no fault and keeps the score", async () => {
  await showTrait(trait("braking", 100, 100));
  expect(within(page("braking")).getByText("No fault recurred in your analysed laps.")).toBeDefined();
  expect(card("Braking").getAllByText("100").length).toBeGreaterThan(0);
});

test("a driver without laps keeps every card and sees no invented score", async () => {
  const ids = ["braking", "trail-braking", "throttle", "consistency", "tyre-management", "racecraft"] as const;
  await show({ overview: driverOverview({
    career: { laps: 0, drivenSeconds: 0, distanceMeters: null, distanceLaps: 0, circuits: 0, sessions: 0, pendingSessions: 0 },
    coverage: { eligibleLaps: 0, analysedLaps: 0, currentAnalysedLaps: 0 },
    traits: ids.map((id) => trait(id, null)), strength: null, next: null, pace: NO_PACE,
  }) });
  expect(card("Style fingerprint").getByText("No laps to analyse")).toBeDefined();
  expect(card("Style fingerprint").getAllByText("Shows once two measured traits have different scores.")).toHaveLength(2);
  expect(card("Pace trend").getByText("No pace laps in the last 180 days.")).toBeDefined();
  expect(within(page("braking")).getAllByText("Drive 10 more laps to see this.")).toHaveLength(1);
  expect(within(page("braking")).getAllByRole("heading", { level: 4 }).map((heading) => heading.nextElementSibling?.textContent)).toEqual(["—", "—", "—", "—"]);
  expect(card("AI summary").getByRole("button", { name: "Refresh AI summary" })).toBeDefined();
  expect(labels().every((button) => !/\d/.test(button.textContent!))).toBe(true);
});
