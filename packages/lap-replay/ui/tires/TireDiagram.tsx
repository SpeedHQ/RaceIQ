import { useMemo } from "react";
import { getGame } from "@raceiq/shared/games/registry"
import type { SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";
import { resolveWheelStates } from "@raceiq/analysis-core/racing/analysis/metric-values";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities"
import { WeightShiftRadar } from "./WeightShiftRadar";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { resolveTireStatuses, tractionMetricFor } from "@raceiq/scene-3d/vehicle-dynamics";
import { tireTemperatureReadings } from "@raceiq/scene-3d/tire-temperature-profile"
import { normalizeSuspensionTravel, suspensionCornerThresholds } from "@raceiq/scene-3d/suspension";
import { steeringTopDownDegrees } from "@raceiq/scene-3d/wireframe-utils";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { m } from "@raceiq/client-platform/messages";
import { SuspBar } from "./SuspBar";
import { WheelCard } from "./WheelCard";

const WHEELS = ["FL", "FR", "RL", "RR"] as const;
const numericWheels = (frame: SemanticAnalysisFrame, id: string): (number | null)[] => {
  const value = frame.values[id];
  return WHEELS.map((_, index) => (Array.isArray(value) && typeof value[index] === "number" && Number.isFinite(value[index]) ? value[index] : null));
};
const numeric = (frame: SemanticAnalysisFrame, id: string): number | null => {
  const value = frame.values[id];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};

type EstimatedSlipAngles = readonly [number | null, number | null, number | null, number | null];

function SemanticTireDiagram({ frame, gameId, readable = false, estimatedSlipAngles, suspensionIdle }: { frame: SemanticAnalysisFrame; gameId: Parameters<typeof getGame>[0]; readable?: boolean; estimatedSlipAngles?: EstimatedSlipAngles; suspensionIdle?: SuspensionIdle | null }) {
  const units = useUnits();
  const adapter = getGame(gameId);
  const analysis = resolveAnalysisTelemetry(adapter);
  const suspensionThresholds = useMemo(() => suspensionCornerThresholds(adapter.suspensionThresholds.values, suspensionIdle?.norm), [adapter, suspensionIdle]);
  const temperatureBinding = analysis.tireTemperature.source !== "unavailable" && analysis.tireTemperature.binding?.kind === "value"
    ? analysis.tireTemperature.binding
    : undefined;
  const primarySemanticId = temperatureBinding?.semanticId ?? "tire.temperature.surface.representative";
  const primaryKind = primarySemanticId.includes("carcass") ? "carcass" as const : primarySemanticId === "tire.temperature.core" ? "core" as const : "surface" as const;
  const carcassLeft = numericWheels(frame, "tire.temperature.carcass.left");
  const carcassMiddle = numericWheels(frame, "tire.temperature.carcass.middle");
  const carcassRight = numericWheels(frame, "tire.temperature.carcass.right");
  // The bar uses compression-normalized travel; the millimetre label always shows the game's absolute travel.
  const suspensionM = numericWheels(frame, "suspension.suspension-travel-m");
  const reportedSuspension = numericWheels(frame, "suspension.norm-suspension-travel");
  // Replays can omit normalized travel; scale metres with the game's shared range, as packet normalization does.
  const suspension = reportedSuspension.every((value) => value === null) && suspensionM.every((value) => value !== null)
    ? normalizeSuspensionTravel(suspensionM, adapter.suspensionTravelRangeMm)
    : reportedSuspension;
  const brakes = numericWheels(frame, "brakes.brake-temp");
  const wear = numericWheels(frame, "tires.tire-wear");
  const states = resolveWheelStates(frame, tractionMetricFor(analysis, estimatedSlipAngles));
  const statuses = resolveTireStatuses(frame, analysis, estimatedSlipAngles);
  const steering = numeric(frame, "inputs.steer");
  const healthAvailable = wear.some((value) => value != null);
  const showMillimeters = analysis.suspensionTravel.source !== "unavailable" && analysis.suspensionTravel.display === "millimeters";
  const showWheelState = states.some((state) => state != null);
  // Steer is right-positive for every game; SVG rotation is clockwise-positive.
  const steerAngle = steeringTopDownDegrees(steering ?? adapter.steeringCenter, adapter);
  const wheel = (index: number, outerSide: "left" | "right") => {
    const resolvedState = states[index];
    const state = resolvedState ? { state: resolvedState.state, slipRatio: resolvedState.slipRatio } : { state: "idle" as const, slipRatio: 0 };
    return (
      <WheelCard
        label={WHEELS[index]}
        readable={readable}
        temperatureReadings={tireTemperatureReadings(frame, index, outerSide, primarySemanticId, primaryKind)}
        carcassBands={[carcassLeft[index], carcassMiddle[index], carcassRight[index]]}
        wear={wear[index] ?? 0}
        tireStatus={statuses[index] ?? null}
        outerSide={outerSide}
        wheelState={state}
        steerAngle={index < 2 ? steerAngle : 0}
        thresholds={units.thresholds}
        tempFn={units.temp}
        tempUnit={units.tempUnit}
        onRumble={false}
        puddleDepth={0}
        brakeTemp={brakes[index] ?? undefined}
        showWheelState={showWheelState}
        tempCaption={analysis.tireTemperature.source === "direct" && analysis.tireTemperature.freshness === "pit-snapshot" ? m.analyse_wheels_pit_temp() : m.analyse_wheels_temp()}
        healthCaption={analysis.tireHealth.source === "direct" && analysis.tireHealth.freshness === "pit-snapshot" ? m.analyse_wheels_pit_health() : m.analyse_wheels_health()}
        healthAvailable={healthAvailable}
      />
    );
  };
  const suspensionBar = (index: number) => {
    const normalized = suspension[index];
    const meters = suspensionM[index];
    if (normalized === null && meters === null) return null;
    return (
      <div className="shrink-0 pt-6">
        <SuspBar
          norm={normalized ?? 0}
          thresholds={suspensionThresholds[index]!}
          calibrated={suspensionIdle != null}
          mmTravel={showMillimeters && meters !== null ? meters * 1000 : undefined}
          mmMode={adapter.suspensionThresholds.millimeterMode ?? "absolute"}
        />
      </div>
    );
  };
  return (
    <div className={readable ? "relative mx-auto grid w-full min-w-0 grid-rows-2" : "mx-auto flex w-full min-w-max max-w-sm shrink-0 flex-col gap-2"}>
      <div className={`flex w-full items-start justify-between ${readable ? "" : "gap-4"}`}>
        <div className="flex shrink-0 items-start gap-1">
          {wheel(0, "left")}
          {suspensionBar(0)}
        </div>
        <div className="flex shrink-0 items-start gap-1">
          {suspensionBar(1)}
          {wheel(1, "right")}
        </div>
      </div>
      {!readable && <div className="pointer-events-none flex justify-center">
        <WeightShiftRadar frame={frame} gameId={gameId} />
      </div>}
      <div className={`flex w-full items-start justify-between ${readable ? "" : "gap-4"}`}>
        <div className="flex shrink-0 items-start gap-1">
          {wheel(2, "left")}
          {suspensionBar(2)}
        </div>
        <div className="flex shrink-0 items-start gap-1">
          {suspensionBar(3)}
          {wheel(3, "right")}
        </div>
      </div>
      {/* Wheel centers sit at SVG y=55; exclude the readouts below each axle, and clear the front suspension values. */}
      {readable && <div className="absolute top-[calc(25%+61px)] left-1/2 flex -translate-x-1/2 -translate-y-1/2 justify-center">
        <WeightShiftRadar frame={frame} gameId={gameId} compact />
      </div>}
    </div>
  );
}

/**
 * TireDiagram — Arranges canonical telemetry in a front/rear axle layout.
 */
export function TireDiagram(props: ({ view: LiveTelemetryView; frame?: never; gameId?: never } | { frame: SemanticAnalysisFrame; gameId: Parameters<typeof getGame>[0]; view?: never }) & { readable?: boolean; estimatedSlipAngles?: EstimatedSlipAngles; suspensionIdle?: SuspensionIdle | null }) {
  if (props.view) {
    const { view } = props;
    const values: SemanticAnalysisFrame["values"] = {
      "inputs.steer": view.inputs.steer,
      "motion.speed": view.motion.speedMps,
      "tire.temperature.surface.representative": view.tires.surfaceTemperatureC && Object.values(view.tires.surfaceTemperatureC).map((profile) => profile.representative),
      "tire.temperature.surface.inner": view.tires.surfaceTemperatureC && Object.values(view.tires.surfaceTemperatureC).map((profile) => profile.inner),
      "tire.temperature.surface.middle": view.tires.surfaceTemperatureC && Object.values(view.tires.surfaceTemperatureC).map((profile) => profile.middle),
      "tire.temperature.surface.outer": view.tires.surfaceTemperatureC && Object.values(view.tires.surfaceTemperatureC).map((profile) => profile.outer),
      "tire.temperature.core": view.tires.coreTemperatureC && Object.values(view.tires.coreTemperatureC),
      "tire.temperature.carcass.left": view.tires.carcassTemperatureC && Object.values(view.tires.carcassTemperatureC).map((profile) => profile.left),
      "tire.temperature.carcass.middle": view.tires.carcassTemperatureC && Object.values(view.tires.carcassTemperatureC).map((profile) => profile.middle),
      "tire.temperature.carcass.right": view.tires.carcassTemperatureC && Object.values(view.tires.carcassTemperatureC).map((profile) => profile.right),
      "tires.tire-wear": view.tires.wear && Object.values(view.tires.wear),
      "tires.tire-slip-angle": view.tires.slipAngleRad && Object.values(view.tires.slipAngleRad),
      "tires.normalized-tire-slip-angle": view.tires.normalizedSlipAngle && Object.values(view.tires.normalizedSlipAngle),
      "tires.tire-slip-ratio": view.tires.slipRatio && Object.values(view.tires.slipRatio),
      "tires.wheel-rotation-speed": view.tires.rotationRadS && Object.values(view.tires.rotationRadS),
      "tires.tire-radius": view.tires.radiusM && Object.values(view.tires.radiusM),
      "suspension.norm-suspension-travel": view.tires.suspensionNormalized && Object.values(view.tires.suspensionNormalized),
      "suspension.suspension-travel-m": view.tires.suspensionTravelM && Object.values(view.tires.suspensionTravelM),
      "brakes.brake-temp": view.tires.brakeTemperatureC && Object.values(view.tires.brakeTemperatureC),
    };
    return <SemanticTireDiagram frame={{ values, states: {}, freshness: {} }} gameId={view.simulator} readable={props.readable} suspensionIdle={props.suspensionIdle} />;
  }
  return <SemanticTireDiagram frame={props.frame} gameId={props.gameId} readable={props.readable} estimatedSlipAngles={props.estimatedSlipAngles} suspensionIdle={props.suspensionIdle} />;
}
