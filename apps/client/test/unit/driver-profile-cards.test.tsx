import { render, screen, within } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import { CareerRecord } from "../../src/components/driver/CareerRecord";
import { FaultsCard } from "../../src/components/driver/FaultsCard";
import { FocusCards } from "../../src/components/driver/FocusCards";
import { DriverProfileView, type DriverProfileViewProps } from "../../src/components/driver/DriverProfileView";
import { StyleFingerprintCard } from "../../src/components/driver/StyleFingerprintCard";
import { driverOverview, NO_PACE, SIX_TRAITS, trait } from "../support/driver-overview";

type Overview = ReturnType<typeof driverOverview>;
const noop = () => undefined;
const idle = { running: false, processed: 0, failed: false, onStart: noop };
const card = (heading: string) => within(screen.getByRole("heading", { name: heading }).closest("section")!);
const traitLines = () => within(card("Style fingerprint").getAllByRole("list")[0]!).getAllByRole("listitem").map((item) => item.textContent);

function renderView(overview: Overview) {
  const props: DriverProfileViewProps = {
    overview, overviewFailed: false, onRetryOverview: noop, formatDistance: (meters) => `${meters} m`, backfill: idle,
    ai: { plan: null, grounded: false, planDate: null, runError: null, loadFailed: false, onRetry: noop },
    details: { open: false, onOpenChange: noop, fingerprint: null, failed: false, onRetry: noop, corners: { status: null, analysis: null, unavailable: false, recording: false, starting: false, loadFailed: false, onStart: noop, onRetry: noop }, runHistory: [] },
  };
  return render(<DriverProfileView {...props} />);
}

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

test("strength and next name their trait, its change and its most frequent fault", () => {
  const traits = [
    trait("throttle", 100, 50),
    trait("tyre-management", 20, 100, { topDetector: { id: "driving-understeer-scrub", label: "x", lapsAffected: 8, lapsChecked: 10 } }),
  ];
  const view = render(<FocusCards overview={driverOverview({ traits, strength: "throttle", next: "tyre-management" })} />);
  expect(card("Strength").getByText("Throttle application")).toBeDefined();
  expect(card("Strength").getByText("Up 50 points on the previous 90 days")).toBeDefined();
  expect(card("Next").getByText("Tyre management")).toBeDefined();
  expect(card("Next").getByText("Understeer scrub on 8 of 10 laps")).toBeDefined();

  view.rerender(<FocusCards overview={driverOverview()} />);
  expect(card("Strength").getByText("Down 4 points on the previous 90 days")).toBeDefined();
  view.rerender(<FocusCards overview={driverOverview({ traits: [trait("braking", 50)], next: null })} />);
  expect(card("Strength").getByText("New")).toBeDefined();
  view.rerender(<FocusCards overview={driverOverview({ strength: null, next: null })} />);
  expect(card("Strength").getByText("Shows once two measured traits have different scores.")).toBeDefined();
});

test("each trait is read out with its score and change, or with the reason it has none", () => {
  const traits = [
    trait("braking", 80, 84), trait("trail-braking", 75, 75), trait("throttle", 70, 50), trait("consistency", 50),
    trait("tyre-management", null, null, { unavailableReason: "not-analysed" }), trait("racecraft", null, null, { unavailableReason: "unsupported-by-game" }),
  ];
  render(<StyleFingerprintCard overview={driverOverview({ traits })} backfill={idle} />);
  expect(traitLines()).toEqual([
    "Braking: 80, down 4", "Trail braking: 75, no change", "Throttle application: 70, up 20", "Consistency: 50, New",
    "Tyre management: not measured, laps not analysed yet", "Racecraft: not measured, not supported by this game",
  ]);
});

test("the graph has one corner per measured trait and an outline only when every trait has an earlier score", () => {
  const corners = () => screen.queryByTestId("driver-fingerprint-current")?.getAttribute("points")?.split(" ").length;
  const view = render(<StyleFingerprintCard overview={driverOverview()} backfill={idle} />);
  expect(corners()).toBe(6);
  expect(screen.getByTestId("driver-fingerprint-previous")).toBeDefined();

  const five = SIX_TRAITS.map((item, index) => (index === 5 ? trait("racecraft", null) : index === 1 ? trait("trail-braking", 75) : item));
  view.rerender(<StyleFingerprintCard overview={driverOverview({ traits: five })} backfill={idle} />);
  expect(corners()).toBe(5);
  expect(screen.queryByTestId("driver-fingerprint-previous")).toBeNull();

  const two = SIX_TRAITS.map((item, index) => (index === 0 || index === 2 ? item : trait(item.id, null)));
  view.rerender(<StyleFingerprintCard overview={driverOverview({ traits: two })} backfill={idle} />);
  expect(screen.queryByTestId("driver-fingerprint-graph")).toBeNull();
});

test("faults keep the server's order, and only measured time loss is shown", () => {
  const faults: Overview["faults"] = [
    { id: "driving-coasting", trait: "braking", lapsAffected: 5, lapsChecked: 10, medianTimeLossS: 0.3 },
    { id: "driving-understeer-scrub", trait: "tyre-management", lapsAffected: 8, lapsChecked: 10, medianTimeLossS: null },
  ];
  render(<FaultsCard overview={driverOverview({ faults })} />);
  const [first, second] = screen.getAllByRole("listitem").map((item) => item.textContent);
  expect(first).toBe("Coasting5 of 10 laps · 0.30 s lost per affected lap");
  expect(second).toBe("Understeer scrub8 of 10 laps");
});

test("no faults reads differently for clean laps and for laps that were never analysed", () => {
  const view = render(<FaultsCard overview={driverOverview()} />);
  expect(screen.getByText("No fault recurred in your analysed laps.")).toBeDefined();
  view.rerender(<FaultsCard overview={driverOverview({ coverage: { eligibleLaps: 20, analysedLaps: 10, currentAnalysedLaps: 0 } })} />);
  expect(screen.getByText("No laps from the last 90 days have been analysed yet.")).toBeDefined();
  expect(screen.queryByText(/No fault recurred/)).toBeNull();
});

test("a driver without laps, or without recent laps, gets an explanation instead of zero scores", () => {
  const empty = driverOverview({
    career: { laps: 0, drivenSeconds: 0, distanceMeters: null, distanceLaps: 0, circuits: 0, sessions: 0, pendingSessions: 0 },
    coverage: { eligibleLaps: 0, analysedLaps: 0, currentAnalysedLaps: 0 },
    traits: SIX_TRAITS.map(({ id }) => trait(id, null)), strength: null, next: null, pace: NO_PACE,
  });
  const view = renderView(empty);
  expect(screen.getByText("No laps yet. Drive a few laps to start your profile.")).toBeDefined();
  expect(screen.queryByTestId("driver-fingerprint-graph")).toBeNull();
  expect(traitLines().every((line) => line!.endsWith("not measured, not enough evidence"))).toBe(true);
  view.unmount();

  renderView({ ...empty, career: { ...empty.career, laps: 10 } });
  expect(screen.getByText("No laps in the last 180 days. Drive again to measure your current form.")).toBeDefined();
  expect(within(screen.getByRole("region", { name: "Career record" })).getByText("10")).toBeDefined();
  expect(card("Pace trend").getByText("No pace laps in the last 180 days.")).toBeDefined();
});
