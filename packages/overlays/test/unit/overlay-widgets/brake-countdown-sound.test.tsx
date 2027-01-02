import { afterEach, beforeEach, expect, test } from "bun:test";
import { render } from "@raceiq/test-dom";
import { replaceGlobals } from "@raceiq/test-dom/replace-globals";
import { getSampleOverlayTelemetry } from "../../../ui/components/overlay-sample";
import { BrakePointsWidget } from "../../../ui/components/widgets/PracticeWidgets";
import { OverlaySampleContext } from "../../../ui/lib/overlay-widgets/sample";

const SPEED_MPS = 50;
let tones: number[] = [];
let globals: ReturnType<typeof replaceGlobals>;

beforeEach(() => {
  tones = [];
  globals = replaceGlobals();
  globals.define(globalThis, "AudioContext", class {
    state = "running";
    currentTime = 0;
    destination = {};
    createOscillator = () => ({ frequency: { set value(hz: number) { tones.push(hz); } }, connect: (node: unknown) => node, start() {}, stop() {} });
    createGain = () => ({ gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (node: unknown) => node });
    close = async () => {};
  });
});

afterEach(() => globals.restore());

test("driving up to a brake point on the racing line beeps three times and then sounds the brake tone", () => {
  const sample = getSampleOverlayTelemetry();
  const marker = { lapDistanceM: 800, entrySpeedMps: 60, minSpeedMps: 20 };
  const reference = { lapTimeS: 90, nextThrottle: null, lastBrake: null, lastThrottle: null, lastSegment: null };
  const widgetAt = (distanceToM: number) => {
    const inputMarkers = { available: true, references: { "racing-line": { ...reference, nextBrake: { distanceToM, marker } } } };
    const value = { ...sample, frame: { ...sample.frame, context: { ...sample.frame.context, inputMarkers } }, view: { ...sample.view, motion: { ...sample.view.motion, speedMps: SPEED_MPS } } };
    return <OverlaySampleContext.Provider value={value as never}><BrakePointsWidget unit="metric" reference="racing-line" audibleCountdown /></OverlaySampleContext.Provider>;
  };
  const { rerender } = render(widgetAt(200));
  for (let distance = 195; distance >= 0; distance -= 5) rerender(widgetAt(distance));
  expect(tones).toEqual([880, 880, 880, 1320]);
});
