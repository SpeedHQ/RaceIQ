import type { Meta, StoryObj } from "@storybook/tanstack-react";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { AnalyseDynamicsPanel } from "../components/analyse/AnalyseDynamicsPanel";

const units = { temp: (value: number) => value, tempLabel: "°C", thresholds: { cold: 75, warm: 115, hot: 150 } } as never;
const cornering: SemanticAnalysisFrame = {
  values: {
    "motion.speed": 40,
    "motion.acceleration-x": -6,
    "motion.angular-velocity-y": 0.1,
    "inputs.steer": 20,
    "brakes.brake-bias": 0.56,
    "tires.wheel-rotation-speed": [125, 125, 124, 124],
    "tires.tire-slip-ratio": [0.02, 0.03, 0.09, 0.18],
    "tires.tire-slip-angle": [0.12, 0.11, 0.05, 0.04],
    "tires.normalized-tire-slip-angle": [0.2, 0.2, 0.05, 0.05],
    "tires.tire-combined-slip": [0.4, 0.9, 1.05, 1.3],
    "tires.wheel-on-rumble-strip": [1, 0, 0, 0],
    "tires.wheel-in-puddle-depth": [0, 0.25, 0, 0],
    "tire.temperature.surface.representative": [70, 92, 121, 155],
  },
  states: {},
  freshness: {},
};

const meta: Meta<typeof AnalyseDynamicsPanel> = {
  component: AnalyseDynamicsPanel,
  args: { frame: cornering, gameId: "fm-2023", units },
  decorators: [(Story) => <div className="w-[22rem] p-4"><Story /></div>],
};
export default meta;
type Story = StoryObj<typeof AnalyseDynamicsPanel>;

export const Understeer: Story = {};

export const Oversteer: Story = {
  args: { frame: { ...cornering, values: { ...cornering.values, "tires.normalized-tire-slip-angle": [0.05, 0.05, 0.2, 0.2] } } },
};

export const EstimatedSlipAngles: Story = {
  args: {
    gameId: "ams2",
    estimatedSlipAngles: [0.03, 0.03, 0.02, 0.02],
    angleDisclosure: "Estimated geometry uses road-going Volkswagen Polo proxy dimensions.",
  },
};

export const BrakeMigrationAndInnerTemperatures: Story = {
  args: {
    gameId: "lmu",
    frame: { ...cornering, values: { ...cornering.values, "diagnostics.migration": 3, "tire.temperature.carcass.representative": [84, 86, 88, 90] } },
  },
};

export const NoTelemetry: Story = {
  args: { frame: { values: {}, states: {}, freshness: {} } },
};
