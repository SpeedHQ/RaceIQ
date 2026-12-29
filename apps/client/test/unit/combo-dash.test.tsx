import { renderWithQueries, screen, testQueryClient } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { fakePit } from "@raceiq/overlays/sample-telemetry";
import type { ComponentProps } from "react";
import { ComboDash } from "../../src/components/dashes/ComboDash";
import { ControlLabelsHost } from "../../src/features/control-labels-host";
import { fakeAllDataTelemetryView } from "../../src/stories/fakeData";

type Props = ComponentProps<typeof ComboDash>;

function show(props: Partial<Props>) {
  const queryClient = testQueryClient();
  queryClient.setQueryData(["settings"], DEFAULT_DISPLAY_SETTINGS);
  return renderWithQueries(<ControlLabelsHost><ComboDash view={null} sectors={null} pit={null} unitSystem="metric" {...props} /></ControlLabelsHost>, queryClient);
}
const under = (label: string) => screen.getByText(label).nextElementSibling!.textContent;
const pitWith = (fuelLapsRemaining: number | null, toCliff: NonNullable<Props["pit"]>["tireEstimates"]["toCliff"]) =>
  ({ ...fakePit, fuelLapsRemaining, tireEstimates: { ...fakePit.tireEstimates, toCliff } });

test("the race dash names the tire that will wear out first", () => {
  const { unmount } = show({ pit: pitWith(2.5, [null, 9, 4.2, 6]) });
  expect(under("FUEL")).toBe("2.5laps");
  expect(under("TYRE (RL)")).toBe("4.2laps");
  unmount();
  show({ pit: pitWith(null, [7, 7, 8, 8]) });
  expect(under("FUEL")).toBe("—laps");
  expect(under("TYRE (FL)")).toBe("7.0laps");
});

test("the race dash shows dashes until tire wear is known", () => {
  show({});
  expect(under("FUEL")).toBe("—laps");
  expect(under("TYRE")).toBe("—laps");
  expect(under("LAP")).toBe("-");
});

test("the race dash shows speed in the chosen units with the lap, race length and time left", () => {
  const view = {
    ...fakeAllDataTelemetryView,
    motion: { ...fakeAllDataTelemetryView.motion, speedMps: 10 },
    timing: { ...fakeAllDataTelemetryView.timing, lapNumber: 3, totalLaps: 12, timeLeftS: 125 },
  };
  const { unmount } = show({ view });
  expect(under("KM/H")).toBe("36");
  expect(under("LAP")).toBe("3/122:05");
  expect(screen.getByTestId("time-left").textContent).toBe("2:05");
  unmount();
  show({ view: { ...view, timing: { lapNumber: 3 } }, unitSystem: "imperial" });
  expect(under("MPH")).toBe("22");
  expect(under("LAP")).toBe("3");
});
