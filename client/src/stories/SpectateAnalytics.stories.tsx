import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SpectateAnalytics } from "@raceiq/lap-replay/ui";
import type { ReplaySession, SpectateLap, SpectateSample, SpectateSegment, SpectateSnapshot } from "@raceiq/lap-replay/contracts";
import { LapReplayHostProvider } from "../features/lap-replay-host";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const G = 9.80665;
const TRACK_LENGTH = 1200;
const APEX = 600;
const CORNER_RADIUS = 45;
const STEP_S = 0.05;
const GEAR_TOP_SPEEDS = [0, 22, 33, 44, 55, 66, 80];
const MAX_RPM = 8000;

/** One synthetic driver: where they brake, how slow they go, and how they leave the corner. */
interface DriverStyle {
  brakePoint: number;
  apexSpeed: number;
  exitThrottleSeconds: number;
  lockUp: boolean;
  wheelspin: boolean;
  shiftRpmFraction: number;
  coastMetres: number;
  oversteer: boolean;
  frontTemp: number;
}

const segments: SpectateSegment[] = [
  { name: "Main straight", type: "straight", startFrac: 0, endFrac: 0.3 },
  { name: "Turn 1", type: "corner", startFrac: 0.3, endFrac: 0.62 },
  { name: "Back straight", type: "straight", startFrac: 0.62, endFrac: 1 },
];

function targetSpeed(style: DriverStyle, distance: number): number {
  const straight = 72;
  if (distance < style.brakePoint) return straight;
  if (distance <= APEX) return straight - (straight - style.apexSpeed) * ((distance - style.brakePoint) / (APEX - style.brakePoint));
  return Math.min(straight, style.apexSpeed + (distance - APEX) * 0.12);
}

function buildLap(style: DriverStyle): SpectateLap {
  const samples: SpectateSample[] = [];
  let distance = 0, time = 0, gear = 6, deployed = 0, harvested = 0, store = 3_000_000, apexReachedAt: number | null = null;
  while (distance < TRACK_LENGTH) {
    const speed = targetSpeed(style, distance);
    const nextSpeed = targetSpeed(style, distance + speed * STEP_S);
    const braking = nextSpeed < speed - 0.01;
    const coasting = !braking && distance >= style.brakePoint - style.coastMetres && distance < style.brakePoint;
    if (!braking && distance >= style.brakePoint && apexReachedAt === null) apexReachedAt = time;
    const sinceApex = apexReachedAt === null ? -1 : time - apexReachedAt;
    const exitPhase = sinceApex >= 0 && sinceApex < style.exitThrottleSeconds;
    const throttle = braking || coasting ? 0 : exitPhase ? 80 + 150 * (sinceApex / style.exitThrottleSeconds) : 255;
    const brakeProgress = braking ? (distance - style.brakePoint) / (APEX - style.brakePoint) : 0;
    const brake = braking ? 240 * Math.max(0.05, 1 - brakeProgress * brakeProgress) : 0;
    const inCorner = distance > 480 && distance < 720;
    const lateralG = inCorner ? Math.min(1.7, (speed * speed) / (cornerRadius(distance) * G)) : 0;
    const longitudinalG = braking ? -(speed - nextSpeed) / STEP_S / G : throttle > 0 && speed < 72 ? 0.4 : 0;
    const yawRate = inCorner ? (speed / cornerRadius(distance)) * (style.oversteer && sinceApex >= 0 && sinceApex < 1.2 ? 1.6 : 0.85) : 0;
    const wantedGear = GEAR_TOP_SPEEDS.findIndex((top) => speed <= top * style.shiftRpmFraction);
    const previousGear = gear;
    gear = wantedGear < 0 ? 6 : Math.max(1, wantedGear);
    const rpm = previousGear < gear ? MAX_RPM * style.shiftRpmFraction : MAX_RPM * Math.min(1, speed / GEAR_TOP_SPEEDS[gear]!);
    const lockedFront = style.lockUp && braking && brakeProgress > 0.1 && brakeProgress < 0.18;
    const spinningRear = style.wheelspin && exitPhase && sinceApex > 0.4 && sinceApex < 0.7;
    if (throttle > 200) { deployed += 120_000 * STEP_S; store -= 120_000 * STEP_S; }
    if (brake > 0) { harvested += 90_000 * STEP_S; store += 90_000 * STEP_S; }
    const cornerHeat = inCorner ? 8 : 0;
    samples.push({
      time,
      distance,
      run: 0,
      values: {
        "motion.speed": speed,
        "inputs.accel": throttle,
        "inputs.brake": brake,
        "inputs.gear": gear,
        "engine.current-engine-rpm": rpm,
        "engine.engine-max-rpm": MAX_RPM,
        "motion.acceleration-x": -lateralG * G,
        "motion.acceleration-z": longitudinalG * G,
        "motion.angular-velocity-y": yawRate,
        "tires.tire-slip-ratio": [lockedFront ? -0.25 : -0.02, lockedFront ? -0.22 : -0.02, spinningRear ? 0.3 : 0.03, spinningRear ? 0.28 : 0.03],
        "brakes.brake-bias": 56.5,
        "fuel.ers-deployed": deployed,
        "fuel.ers-harvested": harvested,
        "fuel.ers-store-energy": store,
        "tire.temperature.surface.representative": [style.frontTemp + cornerHeat, style.frontTemp + cornerHeat + 2, 84 + cornerHeat, 85 + cornerHeat],
        "tire.temperature.surface.inner": [style.frontTemp + cornerHeat + 6, style.frontTemp + cornerHeat + 8, 89 + cornerHeat, 90 + cornerHeat],
        "tire.temperature.surface.outer": [style.frontTemp + cornerHeat - 4, style.frontTemp + cornerHeat - 3, 81 + cornerHeat, 81 + cornerHeat],
      },
    });
    distance += speed * STEP_S;
    time += STEP_S;
  }
  return { samples, duration: time, distance: TRACK_LENGTH, hasProgress: true, replay: {} as SpectateLap["replay"] };
}

function cornerRadius(distance: number): number {
  return CORNER_RADIUS + Math.abs(distance - APEX) * 0.4;
}

function timeAt(lap: SpectateLap, distance: number): number {
  const index = lap.samples.findIndex((sample) => sample.distance >= distance);
  if (index <= 0) return index === 0 ? 0 : lap.duration;
  const before = lap.samples[index - 1]!, after = lap.samples[index]!;
  return before.time + (after.time - before.time) * ((distance - before.distance) / (after.distance - before.distance));
}

const lapA = buildLap({ brakePoint: 395, apexSpeed: 21, exitThrottleSeconds: 2.4, lockUp: true, wheelspin: false, shiftRpmFraction: 0.86, coastMetres: 25, oversteer: false, frontTemp: 92 });
const lapB = buildLap({ brakePoint: 420, apexSpeed: 23, exitThrottleSeconds: 1.6, lockUp: false, wheelspin: true, shiftRpmFraction: 0.97, coastMetres: 0, oversteer: true, frontTemp: 88 });
const grid = Array.from({ length: TRACK_LENGTH / 10 + 1 }, (_, index) => index * 10);

function session(b: SpectateLap | null): ReplaySession {
  return {
    gameId: "ams2",
    a: lapA,
    b,
    comparison: {
      lapA: { id: 1, lapNumber: 4 } as ReplaySession["comparison"]["lapA"],
      lapB: b ? { id: 2, lapNumber: 7 } as ReplaySession["comparison"]["lapA"] : null,
      ...(b ? {
        traces: { distance: grid } as NonNullable<ReplaySession["comparison"]["traces"]>,
        timeDelta: grid.map((distance) => timeAt(lapA, distance) - timeAt(b, distance)),
      } : {}),
    },
  };
}

function snapshotAt(distance: number): SpectateSnapshot {
  const reading = { time: timeAt(lapA, distance), distance, pose: null, values: {} };
  return { time: reading.time, duration: lapA.duration, playing: false, speed: 1, positionLock: true, canLock: true, seeking: false, generation: 0, seekGeneration: 0, a: reading, b: reading };
}

type Tool = "all" | "delta" | "grip" | "braking" | "throttle" | "phases" | "apex" | "coasting" | "shifts" | "handling" | "slip" | "ers" | "tires";

function AnalyticsStory({ comparing, distance, tool }: { comparing: boolean; distance: number; tool: Tool }) {
  return (
    <div data-analytics-tool={tool} className="w-96 border border-app-border bg-app-bg">
      {tool !== "all" && <style>{`[data-analytics-tool="${tool}"] [data-analytics-group]:not([data-analytics-group="${tool}"]) { display: none; }`}</style>}
      <SpectateAnalytics pair={session(comparing ? lapB : null)} segments={segments} snapshot={snapshotAt(distance)} />
    </div>
  );
}

const meta = {
  title: "Replay/Data Panel Analysis",
  component: AnalyticsStory,
  args: { comparing: true, distance: 560, tool: "all" },
  argTypes: {
    distance: { control: { type: "range", min: 0, max: TRACK_LENGTH - 1, step: 10 } },
    tool: { control: "select", options: ["all", "delta", "grip", "braking", "throttle", "phases", "apex", "coasting", "shifts", "handling", "slip", "ers", "tires"] },
  },
  parameters: { layout: "padded" },
  decorators: [(Story) => <QueryClientProvider client={queryClient}><LapReplayHostProvider><Story /></LapReplayHostProvider></QueryClientProvider>],
} satisfies Meta<typeof AnalyticsStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const CompareTurn1: Story = {};
export const SingleLapReplay: Story = { args: { comparing: false } };
export const MainStraight: Story = { args: { distance: 200 } };
export const DeltaMovement: Story = { args: { tool: "delta" } };
export const GripUsage: Story = { args: { tool: "grip" } };
export const Braking: Story = { args: { tool: "braking" } };
export const ThrottlePickup: Story = { args: { tool: "throttle" } };
export const CornerPhases: Story = { args: { tool: "phases" } };
export const Apex: Story = { args: { tool: "apex" } };
export const Coasting: Story = { args: { tool: "coasting" } };
export const Shifts: Story = { args: { tool: "shifts", distance: 900 } };
export const Handling: Story = { args: { tool: "handling" } };
export const WheelSlip: Story = { args: { tool: "slip" } };
export const Ers: Story = { args: { tool: "ers" } };
export const TireTemperatures: Story = { args: { tool: "tires" } };
