import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect } from "storybook/test";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import type { SemanticTuneSample } from "@raceiq/analysis-core/racing/laps/semantic-tune";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { TrackFocusViewInner } from "@raceiq/session-analyse/ui";
import { downsampleLap } from "@raceiq/analysis-core/racing/laps/trace/build";

function makePacket(i: number, n: number, lapTime: number, wobble: number): TelemetryPacket {
  const f = i / (n - 1);
  const dist = f * 3000;
  const speed = (60 + 40 * Math.sin(f * Math.PI * 3) + wobble * Math.sin(f * 40)) / 3.6;
  return {
    TimestampMS: Math.round(f * lapTime * 1000),
    DistanceTraveled: dist,
    PositionX: Math.sin(f * Math.PI * 2) * 400 + Math.sin(f * 9) * 20,
    PositionZ: Math.cos(f * Math.PI * 2) * 250 + Math.cos(f * 7) * 15,
    Speed: speed,
    Accel: Math.max(0, Math.min(255, 180 + 60 * Math.sin(f * Math.PI * 5))),
    Brake: Math.max(0, Math.min(255, f % 0.3 < 0.05 ? 200 : 0)),
    Steer: Math.round(Math.sin(f * Math.PI * 6) * 100 + wobble * 8),
    TireTempFL: 85 + 8 * Math.sin(f * 5) + wobble,
    TireTempFR: 87 + 8 * Math.sin(f * 5 + 1) + wobble,
    TireTempRL: 82 + 6 * Math.sin(f * 5 + 2) + wobble,
    TireTempRR: 84 + 6 * Math.sin(f * 5 + 3) + wobble,
    TirePressureFrontLeft: 27.5 + 0.2 * Math.sin(f * 3),
    TirePressureFrontRight: 27.6 + 0.2 * Math.sin(f * 3 + 1),
    TirePressureRearLeft: 26.8 + 0.2 * Math.sin(f * 3 + 2),
    TirePressureRearRight: 26.9 + 0.2 * Math.sin(f * 3 + 3),
  } as unknown as TelemetryPacket;
}

function makeLapTelemetry(lapTime: number, wobble: number): TelemetryPacket[] {
  const n = 400;
  return Array.from({ length: n }, (_, i) => makePacket(i, n, lapTime, wobble));
}

const LAP_TIMES = [92.4, 91.8, 91.55, 91.9, 91.3, 92.1];
const laps: LapMeta[] = LAP_TIMES.map((t, i) => ({
  id: i + 1,
  sessionId: 1,
  lapNumber: i + 1,
  lapTime: t,
  isValid: i !== 3,
  classification: null,
  createdAt: new Date().toISOString(),
  carId: "42",
  trackId: "7",
  processing: { state: "ready", stage: null, error: null },
}));

const telemetryByLap = new Map(laps.map((l, i) => [l.id, makeLapTelemetry(l.lapTime, i === 3 ? 40 : 6)]));

const traces = laps.flatMap((l) => {
  const trace = downsampleLap(l.id, l.lapNumber, l.isValid, telemetryByLap.get(l.id)!, null);
  return trace ? [{ ...trace, fuel: trace.frac.map((frac) => 1 - frac * 0.05), tireWearTrace: null }] : [];
});

const bestLap = laps.reduce((a, b) => (b.isValid && b.lapTime < a.lapTime ? b : a), laps[0]);

const focusTelemetry: SemanticTuneSample[] = telemetryByLap.get(bestLap.id)!.map((packet) => ({
  gameId: "f1-2025", positionM: { x: packet.PositionX, z: packet.PositionZ }, distanceM: packet.DistanceTraveled, speedMps: packet.Speed, fuelUnit: "fraction",
}));

const issues: TuneIssue[] = [
  { kind: "oversteer", severity: "warn", corner: "T4", distanceFrac: 0.32, detail: "Rear steps out mid-corner at T4 (-0.15 slip angle)" },
  { kind: "brake-lockup", severity: "critical", corner: "T7", distanceFrac: 0.61, detail: "FL locking under braking into T7 (-0.28 slip)" },
  { kind: "tyre-pressure", severity: "info", detail: "Average rear pressure trending 0.3 bar low across the stint" },
];

const insights: LapInsight[] = [
  { id: "late-braking", category: "driving", severity: "warning", label: "Late braking", detail: "Braked 12 m later than your best lap into T7", frameIndices: [244], occurrencePackets: [244] },
];

const meta: Meta<typeof TrackFocusViewInner> = {
  title: "Tunes/TrackFocusView",
  decorators: [(Story) => <div className="@container/workspace min-h-screen bg-app-bg text-app-text"><Story /></div>],
  component: TrackFocusViewInner,
};
export default meta;

type Story = StoryObj<typeof TrackFocusViewInner>;

export const Default: Story = {
  args: {
    gameId: "f1-2025",
    baseTraces: traces,
    traces,
    primaryLapId: bestLap.id,
    focusTelemetry,
    focusSectorTimes: null,
    edges: null,
    corners: [
      { index: 0, label: "T1", distanceStart: 0.08, distanceEnd: 0.12 },
      { index: 1, label: "T4", distanceStart: 0.35, distanceEnd: 0.4 },
      { index: 2, label: "T7", distanceStart: 0.7, distanceEnd: 0.75 },
    ],
    issues,
    insights,
    lineSpread: null,
    nominalSpanMeters: 1000,
  },
};

export const DetectorFindings: Story = {
  args: Default.args,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Detector findings/ }));
    await expect(canvas.getByText("Late braking")).toBeVisible();
    await expect(canvas.queryByTestId("track-issues-list")).toBeNull();
  },
};

export const Braking: Story = {
  args: { ...Default.args, activeTab: "braking" },
};

export const NoIssues: Story = {
  args: {
    ...Default.args,
    issues: [],
    insights: [],
  },
};

export const Empty: Story = {
  args: {
    gameId: "f1-2025",
    baseTraces: [],
    traces: [],
    primaryLapId: null,
    focusTelemetry: null,
    focusSectorTimes: null,
    edges: null,
    corners: [],
    issues: [],
    lineSpread: null,
    nominalSpanMeters: 0,
  },
};
