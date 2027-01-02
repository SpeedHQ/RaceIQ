import { act, renderWithQueries, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { OverlayConfig } from "../../../ui/lib/streaming-config";
import { getSampleOverlayTelemetry } from "../../../ui/components/overlay-sample";
import { StreamOverlay } from "../../../ui/components/StreamOverlay";
import { useOverlayData } from "../../../ui/hooks/useOverlayData";
import { OverlayApi } from "../../support/overlay-api";

initGameAdapters();

beforeEach(() => {
  OverlayApi.install();
  telemetryStore.actions.setConnected(true);
});
afterEach(() => telemetryStore.actions.clearTelemetry());

const config: OverlayConfig = { widget: "racetimeline", unit: "metric", opacity: 1 };

function Widget() {
  return <StreamOverlay config={config} data={useOverlayData(config)} />;
}

function receiveSample(pit: LivePitData) {
  const { schema, frame } = getSampleOverlayTelemetry();
  act(() => {
    telemetryStore.actions.setTelemetrySchema(schema!);
    telemetryStore.actions.setTelemetryFrame({ ...frame!, context: { pit } });
  });
}

const none = [null, null, null, null] as LivePitData["tireEstimates"]["toCliff"];
const pit: LivePitData = {
  fuelPerLap: 2.5, fuelLapsRemaining: 8.4, currentLapFuelUsed: 1, tireLapsToBad: 6.2, tireLapsToCritical: 9,
  tireEstimates: { toCliff: none, toDead: none, wearPerLap: [0, 0, 0, 0] }, tireWearPerLap: 0, pitInLaps: null, limitedBy: null,
  trackLength: 5000, raceTimeLeftSeconds: null, raceLapsRemaining: 4, raceLapsRemainingSource: "laps", fuelToFinish: 10, fuelToAdd: 0,
  pitRequired: false, estimateSource: "session", cliffPct: 40, deadPct: 20, tireLapsRemaining: 6.2,
};

test("the race timeline widget shows the current lap of the live race", () => {
  const { container } = renderWithQueries(<Widget />);
  expect(within(container).queryByTestId("race-timeline")).toBeNull();

  receiveSample(pit);

  const timeline = within(container).getByTestId("race-timeline");
  expect(timeline.querySelector('[data-kind="now"]')?.textContent).toMatch(/\d+/);
});
