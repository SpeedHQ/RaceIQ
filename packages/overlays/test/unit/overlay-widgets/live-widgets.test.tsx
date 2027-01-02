import { act, renderWithQueries, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { InputMarkerReferenceState, LiveInputMarkers } from "@raceiq/shared/racing/live/input-markers";
import type { LivePitData, LiveSegmentTiming, LiveSegmentTimingEntry } from "@raceiq/shared/racing/live/types";
import type { LiveTelemetryFrameMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { OverlayWidget } from "../../../contracts/layout";
import { getSampleOverlayTelemetry } from "../../../ui/components/overlay-sample";
import { StreamOverlay } from "../../../ui/components/StreamOverlay";
import { useOverlayData } from "../../../ui/hooks/useOverlayData";
import { OverlayApi } from "../../support/overlay-api";
import { makeFrame, makeSchema } from "../../support/overlay-widgets";

initGameAdapters();

const UNSUPPORTED = "Unavailable for this game.";

beforeEach(() => {
  OverlayApi.install();
  telemetryStore.actions.setConnected(true);
});
afterEach(() => telemetryStore.actions.clearTelemetry());

function Widget({ widget }: { widget: OverlayWidget }) {
  const config = { widget, unit: "metric" as const, opacity: 1 };
  return <StreamOverlay config={config} data={useOverlayData(config)} />;
}

function openWidget(widget: OverlayWidget) {
  const { container } = renderWithQueries(<Widget widget={widget} />);
  return { container, text: () => container.textContent ?? "" };
}

const bare = makeSchema(["motion.speed"], "f1-2025");

function receive(context: LiveTelemetryFrameMessageV1["context"], schema = bare, values: unknown[] = [60]) {
  act(() => {
    telemetryStore.actions.setTelemetrySchema(schema);
    telemetryStore.actions.setTelemetryFrame(makeFrame(schema, values, context));
  });
}

function receiveSample(context: LiveTelemetryFrameMessageV1["context"]) {
  const { schema, frame } = getSampleOverlayTelemetry();
  act(() => {
    telemetryStore.actions.setTelemetrySchema(schema!);
    telemetryStore.actions.setTelemetryFrame({ ...frame!, context });
  });
}

function markers(last: Partial<InputMarkerReferenceState> | null, available = true): LiveInputMarkers {
  const state = last && { lapTimeS: 90, nextBrake: null, nextThrottle: null, lastBrake: null, lastThrottle: null, lastSegment: null, ...last };
  return { available, references: { last: state, "session-best": null, "all-time-best": null, "racing-line": null } };
}

const brakeIn = (distanceToM: number) => ({ distanceToM, marker: { lapDistanceM: 900, entrySpeedMps: 80, peakBrake: 0.9, minSpeedMps: 30 } });

describe("brake and throttle points", () => {
  test("shows the next braking point, then a countdown near it, and the last corner against the last lap", () => {
    const { text } = openWidget("brakepoints");
    receive({ inputMarkers: markers({ nextBrake: brakeIn(420) }) });
    expect(text()).toContain("Brake points");
    expect(text()).toContain("Last lap");
    expect(text()).toContain("Next braking point in 420 m");
    expect(text()).not.toContain("Last corner");

    receive({ inputMarkers: markers({ nextBrake: brakeIn(120), lastBrake: { deltaM: -7 } }) });
    expect(text()).toContain("Brake in120 m");
    expect(text()).toContain("Last corner7 m earlier");

    receive({ inputMarkers: markers({ nextBrake: brakeIn(120), lastBrake: { deltaM: 12 } }) });
    expect(text()).toContain("Last corner12 m later");
  });

  test("shows no numbers before a reference lap exists", () => {
    const { text } = openWidget("throttlepoints");
    receive({ inputMarkers: markers(null) });
    expect(text()).not.toMatch(/\d/);
    expect(text()).not.toContain(UNSUPPORTED);
  });

  test.each(["brakepoints", "throttlepoints"] as const)("%s says the game is not supported", (widget) => {
    const { text } = openWidget(widget);
    receive({ inputMarkers: markers(null, false) });
    expect(text()).toBe(UNSUPPORTED);
  });
});

describe("segments", () => {
  const entry = (key: number, timing: Partial<LiveSegmentTimingEntry>): LiveSegmentTimingEntry =>
    ({ key: String(key), name: `Turn ${key + 1}`, type: "corner", state: "upcoming", timeS: null, referenceS: null, deltaS: null, lastTimeS: null, lastDeltaS: null, ...timing });

  test("keeps the active card current and colours each time by its delta", () => {
    openWidget("segments");
    const segments: LiveSegmentTiming = {
      status: "live", lapNumber: 2, activeIndex: 3, referenceLapS: 90,
      segments: [
        entry(0, { state: "done", timeS: 10, referenceS: 10.2, deltaS: -0.2 }),
        entry(1, { state: "done", timeS: 12, referenceS: 11.7, deltaS: 0.3 }),
        entry(2, { state: "done", timeS: 9 }),
        entry(3, { state: "active", timeS: 1.5, referenceS: 8 }),
      ],
    };
    receive({ segments });
    const cards = within(screen.getByRole("region", { name: "Track segments" })).getAllByTestId("segment-card");
    expect(cards.map((card) => [card.dataset.offset, card.dataset.tone, card.getAttribute("aria-current")])).toEqual([
      ["-3", "faster", null], ["-2", "slower", null], ["-1", "none", null], ["0", "none", "step"],
    ]);
    expect(cards[0]!.textContent).toBe("Turn 1−0.20 s");
    expect(cards[1]!.textContent).toContain("+0.30 s");
    expect(cards[2]!.textContent).toMatch(/–$/);
  });

  test("a game or track without segments shows no cards", () => {
    const { text } = openWidget("segments");
    receive({ segments: { status: "unsupported", reason: "no-segments" } });
    expect(text()).toBe(UNSUPPORTED);
    expect(screen.queryAllByTestId("segment-card")).toEqual([]);
  });
});

describe("pit and race cards", () => {
  const none = [null, null, null, null] as LivePitData["tireEstimates"]["toCliff"];
  const pit: LivePitData = {
    fuelPerLap: 2.5, fuelLapsRemaining: 8.4, currentLapFuelUsed: 1, tireLapsToBad: 6.2, tireLapsToCritical: 9,
    tireEstimates: { toCliff: none, toDead: none, wearPerLap: [0, 0, 0, 0] }, tireWearPerLap: 0, pitInLaps: null, limitedBy: null,
    trackLength: 5000, raceTimeLeftSeconds: null, raceLapsRemaining: 4, raceLapsRemainingSource: "laps", fuelToFinish: 10, fuelToAdd: 0,
    pitRequired: false, estimateSource: "session", cliffPct: 40, deadPct: 20, tireLapsRemaining: 6.2,
  };

  test("the pit estimate shows fuel and tire laps, and the limit once a stop is needed", () => {
    const { text } = openWidget("pit");
    receiveSample({ pit });
    expect(text()).toMatch(/Fuel laps\s*8\.4\s*laps/);
    expect(text()).toMatch(/Tire laps\s*6\.2\s*laps/);
    expect(text()).toMatch(/Pit in\s*—/i);
    receiveSample({ pit: { ...pit, pitInLaps: 6.2, limitedBy: "tires" } });
    expect(text()).toMatch(/Pit in\s*6\.2\s*laps/i);
  });

  test("the pit window and race widgets show their live cards", async () => {
    const pitWindow = openWidget("pitwindow");
    const race = openWidget("race");
    receiveSample({ pit });
    expect(within(pitWindow.container).getByTestId("pit-call")).toBeTruthy();
    await waitFor(() => expect(race.text()).toMatch(/Position\s*P\d+/));
    expect(race.text()).toMatch(/Lap\s*\d+/);
  });

  test("the pit window shows the laps to the stop without a header", () => {
    const { container, text } = openWidget("pitwindow");
    receiveSample({ pit: { ...pit, pitRequired: true, pitInLaps: 6.2, limitedBy: "tires" } });
    expect(within(container).queryByRole("heading")).toBeNull();
    expect(within(container).getByTestId("pit-call").dataset.phase).not.toBe("unknown");
    expect(text()).toMatch(/\d/);
  });
});

test("timing widgets show the values, trends and flags the game sends", () => {
  const { frame } = getSampleOverlayTelemetry();
  const opened = (["relative", "session", "flags", "delta", "sectors"] as const).map(openWidget);
  receiveSample(frame!.context);
  const [relative, session, flags, delta, sectors] = opened.map(({ text }) => text());
  expect(relative).toMatch(/B\. Racer-0\.842s.*D\. Pace\+1\.517s/);
  expect(screen.getAllByLabelText(/^Gaining \d+\.\d s\/lap$/)).toHaveLength(2);
  expect(session).toContain("Lap5 / 12");
  expect(flags).toContain("Yellow flag");
  expect(delta).toBe("+0.345");
  expect(sectors).toMatch(/S1.*S2.*S3.*Best 1:32\.341/);
});

test("a widget whose frames stop says the telemetry is stale instead of its last value", async () => {
  const now = performance.now.bind(performance);
  const clock = spyOn(performance, "now");
  try {
    const { text } = openWidget("relative");
    receive({});
    expect(text()).toBe(UNSUPPORTED);
    clock.mockImplementation(() => now() + 3_000);
    await waitFor(() => expect(text()).toBe("Telemetry is stale"));
  } finally {
    clock.mockRestore();
  }
});
