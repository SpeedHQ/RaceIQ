import { analyseSemanticIds } from "@raceiq/shared/games/metric-contracts";
import { getGame } from "@raceiq/shared/games/registry";
import { GForceCircle } from "../../src/components/telemetry/GForceCircle";
import {suspensionTravelBias} from "@raceiq/scene-3d/suspension";
import { supportsPositionDependentSceneFeature } from "../../src/lib/wireframe-capabilities";
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";

import { celsiusToFahrenheit } from "@raceiq/frontend-pure/temperature";
import { renderToStaticMarkup as renderMarkup } from "../support/render-markup";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LivePitData, LiveSectorData } from "@raceiq/shared/racing/live/types";
import { EMPTY_RACE_FINISH } from "@raceiq/shared/racing/live/race-finish";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { ComboDash } from "../../src/components/dashes/ComboDash";
import { buildChartData } from "../../src/components/analyse/chart-data";
import { AnalyseF1ErsPanel } from "../../src/components/analyse/AnalyseF1ErsPanel";
import { F1LiveErsSection } from "../../src/components/f1/F1LiveDashboard";
import { AnalyseDataContent, buildAnalyseClipboardJson } from "../../src/components/analyse/AnalyseDataPanel";
import { AnalyseDynamicsPanel } from "../../src/components/analyse/AnalyseDynamicsPanel";
import { MetricsPanel } from "../../src/components/analyse/AnalyseMetricsPanel";
import { AnalyseSuspensionPanel } from "../../src/components/analyse/AnalyseSuspensionPanel";
import { AnalyseTireWheelsPanel } from "../../src/components/analyse/AnalyseTireWheelsPanel";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { LiveTelemetry } from "../../src/components/LiveTelemetry";
import { FuelGauge, PowerTorque } from "../../src/components/telemetry/Gauges";
import { LapTimes } from "@raceiq/overlays/lap-times";
import { PitEstimate } from "@raceiq/race-strategy/ui";
import { SurfaceConditions } from "../../src/components/telemetry/SurfaceConditions";
import { TelemetryCharts } from "../../src/components/telemetry/TelemetryCharts";
import { TireDiagram } from "@raceiq/lap-replay/ui";
import type { SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";
import { LiveTrackConditions } from "@raceiq/setups/ui";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { fakeF1Packet, fakeF1SemanticFixture, fakePit } from "@raceiq/overlays/sample-telemetry";
import { fakeAccPacket, fakeAccSemanticFixture, fakeForzaSemanticFixture } from "../../src/stories/fakeData";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { buildLiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";

function renderToStaticMarkup(element: ReactNode): string {
  return renderMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, element));
}
import { m } from "@raceiq/client-platform/messages";

const semanticFrame = (values: Record<string, unknown>): SemanticAnalysisFrame => ({ values, states: {}, freshness: {} });

initGameAdapters();
if (typeof globalThis.localStorage === "undefined") {
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    configurable: true,
  });
}
const units = {
  tempLabel: "°C",
  thresholds: { cold: 75, warm: 115, hot: 150 },
  temp: (value: number) => value,
} as never;
const parityUnits = {
  ...units,
  speed: (value: number) => value * 2.23694,
  speedLabel: "mph",
  temperatureUnit: "C",
} as never;
function liveView(simulator: GameId, overrides: Partial<LiveTelemetryView> = {}): LiveTelemetryView {
  return {
    simulator,
    streamId: `test-${simulator}`,
    sessionId: 1,
    sequence: 1,
    observedAtMs: 1,
    identity: {},
    motion: {},
    inputs: {},
    engine: {},
    fuel: {},
    timing: {},
    tires: {},
    weather: {},
    aero: {},
    ers: {},
    damage: {},
    session: {},
    race: {},
    competitors: [],
    statusBySemanticId: {},
    ...overrides,
  };
}

const f1ParityFrame = semanticFrame({
  "motion.speed": 30,
  "engine.current-engine-rpm": 12000,
  "inputs.gear": 7,
  "inputs.accel": 204,
  "inputs.brake": 51,
  "inputs.steer": -32,
  "engine.boost": 0.4,
  "engine.power": 745700,
  "engine.torque": 620,
  "fuel.fuel": 0.42,
  "fuel.fuel-capacity": 1,
  "motion.acceleration-x": 4.905,
  "motion.acceleration-z": 9.81,
  "brakes.brake-bias": 0.6,
  "motion.angular-velocity-y": 0.2,
  "tires.tire-combined-slip": [0.2, 0.4, 0.6, 0.8],
  "tires.tire-slip-ratio": [0.1, 0.2, 0.3, 0.4],
  "tires.tire-slip-angle": [0.01, 0.02, 0.03, 0.04],
  "tire.temperature.surface.representative": [90, 91, 92, 93],
  "brakes.brake-temp": [500, 510, 300, 310],
  "tires.wheel-rotation-speed": [100, 101, 102, 103],
  "tires.tire-wear": [0.1, 0.2, 0.3, 0.4],
  "tires.tire-pressure": [24, 24.5, 23.5, 24],
  "suspension.norm-suspension-travel": [0.2, 0.4, 0.6, 0.8],
  "suspension.suspension-travel-m": [0.02, 0.04, 0.06, 0.08],
  "identity.car-ordinal": 1,
  "fuel.ers-store-energy": 2_000_000,
  "fuel.ers-deployed": 400_000,
  "fuel.ers-harvested": 200_000,
  "fuel.ers-deploy-mode": 4,
  "aero.drs-active": true,
});
function packet(gameId: TelemetryPacket["gameId"], overrides: Partial<TelemetryPacket> = {}): TelemetryPacket {
  return {
    gameId,
    Fuel: 0,
    FuelCapacity: undefined,
    CarOrdinal: 1,
    TireTempFL: 0,
    TireTempFR: 0,
    TireTempRL: 0,
    TireTempRR: 0,
    TireWearFL: 0,
    TireWearFR: 0,
    TireWearRL: 0,
    TireWearRR: 0,
    WheelRotationSpeedFL: 0,
    WheelRotationSpeedFR: 0,
    WheelRotationSpeedRL: 0,
    WheelRotationSpeedRR: 0,
    WheelOnRumbleStripFL: 0,
    WheelOnRumbleStripFR: 0,
    WheelOnRumbleStripRL: 0,
    WheelOnRumbleStripRR: 0,
    WheelInPuddleDepthFL: 0,
    WheelInPuddleDepthFR: 0,
    WheelInPuddleDepthRL: 0,
    WheelInPuddleDepthRR: 0,
    TireSlipAngleFL: 0,
    TireSlipAngleFR: 0,
    TireSlipAngleRL: 0,
    TireSlipAngleRR: 0,
    NormSuspensionTravelFL: 0,
    NormSuspensionTravelFR: 0,
    NormSuspensionTravelRL: 0,
    NormSuspensionTravelRR: 0,
    SuspensionTravelMFL: 0.04,
    SuspensionTravelMFR: 0.04,
    SuspensionTravelMRL: 0.04,
    SuspensionTravelMRR: 0.04,
    Speed: 30,
    Steer: 0,
    Power: 0,
    Torque: 0,
    Boost: 0,
    ...overrides,
  } as TelemetryPacket;
}

function renderTireAnalysis(value: TelemetryPacket): string {
  const queryClient = new QueryClient();
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(AnalyseTireWheelsPanel, {
        frame: semanticFrame({
          "tire.temperature.surface.representative": [value.TireTempFL, value.TireTempFR, value.TireTempRL, value.TireTempRR],
          "tires.tire-wear": [value.TireWearFL, value.TireWearFR, value.TireWearRL, value.TireWearRR],
          "tires.tire-slip-angle": [value.TireSlipAngleFL, value.TireSlipAngleFR, value.TireSlipAngleRL, value.TireSlipAngleRR],
          "tires.tire-slip-ratio": [value.TireSlipRatioFL, value.TireSlipRatioFR, value.TireSlipRatioRL, value.TireSlipRatioRR],
          "suspension.norm-suspension-travel": [value.NormSuspensionTravelFL, value.NormSuspensionTravelFR, value.NormSuspensionTravelRL, value.NormSuspensionTravelRR],
          "brakes.brake-temp": [value.BrakeTempFrontLeft, value.BrakeTempFrontRight, value.BrakeTempRearLeft, value.BrakeTempRearRight],
          "inputs.steer": value.Steer,
        }),
        gameId: value.gameId,
        units,
        wearRate: null,
      }),
    ),
  );
}

function renderTireDiagram(value: TelemetryPacket): string {
  const queryClient = new QueryClient();
  const frame = semanticFrame({
    "inputs.steer": value.Steer,
    "tire.temperature.surface.representative": [value.TireTempFL, value.TireTempFR, value.TireTempRL, value.TireTempRR],
    "tires.tire-wear": [value.TireWearFL, value.TireWearFR, value.TireWearRL, value.TireWearRR],
    "tires.tire-slip-angle": [value.TireSlipAngleFL, value.TireSlipAngleFR, value.TireSlipAngleRL, value.TireSlipAngleRR],
    "tires.tire-slip-ratio": [value.TireSlipRatioFL, value.TireSlipRatioFR, value.TireSlipRatioRL, value.TireSlipRatioRR],
    "tires.wheel-rotation-speed": [value.WheelRotationSpeedFL, value.WheelRotationSpeedFR, value.WheelRotationSpeedRL, value.WheelRotationSpeedRR],
    "suspension.norm-suspension-travel": [value.NormSuspensionTravelFL, value.NormSuspensionTravelFR, value.NormSuspensionTravelRL, value.NormSuspensionTravelRR],
    "brakes.brake-temp": [value.BrakeTempFrontLeft, value.BrakeTempFrontRight, value.BrakeTempRearLeft, value.BrakeTempRearRight],
  });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(TireDiagram, { frame, gameId: value.gameId })));
}

describe("telemetry capability UI", () => {
  test("2026 live energy stays in kJ and legacy DRS remains separate", () => {
    const ers = { storeJ: 2_000_000, deployedThisLapJ: 0, deployMode: 3 };
    const modern = renderToStaticMarkup(createElement(F1LiveErsSection, {
      ers,
      aero: { drsActive: true, activeAeroMode: 1, activeAeroAvailable: false, activeAeroActivationDistanceM: 0 },
      electronics: { overtakeAvailable: false, overtakeActive: false, overtakeActivationDistanceM: 0 },
      wireFormat: 2026,
      regulations: true,
    }));
    expect(modern).toContain("2000 kJ");
    expect(modern).toContain("0 kJ");
    expect(modern).toContain("Boost");
    expect(modern).toContain("Active aero");
    expect(modern).toContain("Straight");
    expect(modern).toContain("Unavailable");
    expect(modern).toContain("Disabled");
    expect(modern).not.toContain("50%");
    expect(modern).not.toContain("OPEN");
    const missing = renderToStaticMarkup(createElement(F1LiveErsSection, { ers, aero: {}, electronics: {}, wireFormat: 2026, regulations: true }));
    expect(missing).toContain("Active aero");
    expect(missing).toContain("—");
    const oldCar = renderToStaticMarkup(createElement(F1LiveErsSection, { ers, aero: { drsActive: true }, wireFormat: 2026, regulations: false }));
    expect(oldCar).toContain("OPEN");
    const legacy = renderToStaticMarkup(createElement(F1LiveErsSection, { ers, aero: {}, wireFormat: 2025 }));
    expect(legacy).toContain("50%");
  });
  test("2026 wire identity reaches the actual live projection", () => {
    const sample = { ...fakeF1Packet, ErsDeployMode: 3, f1: { ...fakeF1Packet.f1, ersDeployMode: 3, packetFormat: 2026 as const, carTelemetry2: { activeAeroMode: 0, activeAeroAvailable: false, activeAeroActivationDistance: 0, overtakeAvailable: false, overtakeActive: false, overtakeActivationDistance: 0, regulations2026: true, drivingWrongWay: false } } };
    const { schema, frame } = new LiveTelemetryProjector().project({ packet: sample, receivedAtMs: 1000 });
    expect(schema).toBeDefined();
    expect(frame).toBeDefined();
    const view = buildLiveTelemetryView(schema!, frame!)!;
    expect(view.statusBySemanticId["identity.telemetry-wire-format"]).toMatchObject({ resolution: "ok", freshness: "fresh" });
    expect(Number(view.valuesBySemanticId["identity.telemetry-wire-format"])).toBe(2026);
    expect(view.valuesBySemanticId["identity.f1-regulations-2026"]).toBe(true);
    expect(view.ers.deployMode).toBe(3);
    expect(view.aero).toMatchObject({ activeAeroMode: 0, activeAeroAvailable: false, activeAeroActivationDistanceM: 0 });
    expect(view.electronics).toMatchObject({ overtakeAvailable: false, overtakeActive: false, overtakeActivationDistanceM: 0 });
    const noPacket16 = { ...sample, f1: { ...sample.f1, carTelemetry2: undefined } };
    const missingProjection = new LiveTelemetryProjector().project({ packet: noPacket16, receivedAtMs: 1000 });
    const missingView = buildLiveTelemetryView(missingProjection.schema!, missingProjection.frame!)!;
    expect(missingView.aero.activeAeroAvailable).toBeUndefined();
    expect(missingView.electronics?.overtakeActive).toBeUndefined();
  });
  test("2026 replay shows measured energy without assuming battery capacity or legacy DRS", () => {
    expect(analyseSemanticIds(getGame("f1-2025"))).toContain("identity.telemetry-wire-format");
    expect(analyseSemanticIds(getGame("f1-2025"))).toContain("identity.f1-regulations-2026");
    for (const semanticId of ["aero.active-aero-mode", "aero.active-aero-available", "aero.active-aero-activation-distance", "electronics.overtake-available", "electronics.overtake-active", "electronics.overtake-activation-distance"]) {
      expect(analyseSemanticIds(getGame("f1-2025"))).toContain(semanticId);
    }
    const markup = renderToStaticMarkup(createElement(AnalyseF1ErsPanel, { frame: semanticFrame({
      "identity.telemetry-wire-format": 2026,
      "identity.f1-regulations-2026": true,
      "fuel.ers-store-energy": 2_000_000,
      "fuel.ers-deployed": 0,
      "fuel.ers-deploy-mode": 3,
      "aero.active-aero-mode": 1,
      "aero.active-aero-available": false,
      "aero.active-aero-activation-distance": 0,
      "electronics.overtake-available": false,
      "electronics.overtake-active": false,
      "electronics.overtake-activation-distance": 0,
    }) }));
    expect(markup).toContain("2000 kJ");
    expect(markup).toContain("0 kJ");
    expect(markup).toContain("Boost");
    expect(markup).toContain("Active aero");
    expect(markup).toContain("Straight");
    expect(markup).toContain("Unavailable");
    expect(markup).toContain("Disabled");
    expect(markup).not.toContain("50.0%");
    expect(markup).not.toContain("DRS");
    expect(markup).toContain("—");
    for (const [mode, label] of [[1, "MEDIUM"], [2, "HOTLAP"], [3, "Boost"]] as const) {
      const modeMarkup = renderToStaticMarkup(createElement(AnalyseF1ErsPanel, { frame: semanticFrame({ "identity.telemetry-wire-format": 2026, "fuel.ers-deploy-mode": mode }) }));
      expect(modeMarkup).toContain(label);
    }
    const olderCar = renderToStaticMarkup(createElement(AnalyseF1ErsPanel, { frame: semanticFrame({ "identity.telemetry-wire-format": 2026, "identity.f1-regulations-2026": false, "aero.drs-active": true }) }));
    expect(olderCar).toContain("DRS");
    expect(olderCar).toContain("OPEN");
    const stale = renderToStaticMarkup(createElement(AnalyseF1ErsPanel, { frame: { ...semanticFrame({ "identity.telemetry-wire-format": 2026, "fuel.ers-store-energy": 2_000_000 }), freshness: { "fuel.ers-store-energy": "stale" } } }));
    expect(stale).not.toContain("2000 kJ");
  });
  test("renders complete adapter-gated F1 DRS/ERS panel", () => {
    const markup = renderToStaticMarkup(
      createElement(AnalyseF1ErsPanel, {
        frame: semanticFrame({ "aero.drs-active": true, "fuel.ers-store-energy": 2_000_000, "fuel.ers-deployed": 400_000, "fuel.ers-harvested": 200_000, "fuel.ers-deploy-mode": "4" }),
      }),
    );
    expect(markup).toContain("DRS / ERS");
    expect(markup).toContain("OPEN");
    expect(markup).toContain("50.0%");
    expect(markup).toContain("10.0%");
    expect(markup).toContain("5.0%");
    expect(markup).toContain("Overtake");
  });

  test("renders adapter-supported zero power and torque from canonical views", () => {
    const forzaMarkup = renderToStaticMarkup(
      createElement(PowerTorque, {
        view: { ...fakeForzaSemanticFixture.view, engine: { ...fakeForzaSemanticFixture.view.engine, powerW: 0, torqueNm: 0 } },
      }),
    );
    const f1Markup = renderToStaticMarkup(
      createElement(PowerTorque, {
        view: { ...fakeF1SemanticFixture.view, engine: { ...fakeF1SemanticFixture.view.engine, powerW: 0, torqueNm: 0 } },
      }),
    );
    const accMarkup = renderToStaticMarkup(
      createElement(PowerTorque, {
        view: { ...fakeAccSemanticFixture.view, engine: { ...fakeAccSemanticFixture.view.engine, powerW: 0, torqueNm: 0 } },
      }),
    );

    expect(forzaMarkup).toContain("Power");
    expect(forzaMarkup).toContain("Torque");
    expect(f1Markup).toContain("Power");
    expect(f1Markup).not.toContain("Torque");
    expect(accMarkup).toContain("flex justify-center gap-2");
  });

  test("renders canonical tire temperatures in the selected display unit", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["settings"], { ...DEFAULT_DISPLAY_SETTINGS, temperatureUnit: "F" });
    const view = liveView("acc", {
      motion: { speedMps: 10 },
      inputs: { steer: 0 },
      tires: {
        surfaceTemperatureC: {
          fl: { representative: 100 },
          fr: { representative: 100 },
          rl: { representative: 100 },
          rr: { representative: 100 },
        },
        wear: { fl: 0, fr: 0, rl: 0, rr: 0 },
        rotationRadS: { fl: 30, fr: 30, rl: 30, rr: 30 },
        brakeTemperatureC: { fl: 100, fr: 100, rl: 100, rr: 100 },
      },
    });
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(TireDiagram, { view })));

    expect(markup).toContain("212°F");
    expect(markup).toContain("BRK 212°");
    expect(markup).toContain("GRIP");
    expect(markup).not.toContain("38°F");
  });

  test.each([
    ["ams2", 0, "R"], ["ams2", 11, "N"], ["ams2", 1, "1"], ["ams2", 2, "2"], ["ams2", 6, "6"],
    ["f1-2025", 0, "R"], ["f1-2025", 11, "N"], ["f1-2025", 1, "1"], ["f1-2025", 2, "2"],
  ] as const)("formats %s portable gear %i as %s", (simulator, gear, label) => {
    const markup = renderToStaticMarkup(
      createElement(QueryClientProvider, { client: new QueryClient() },
        createElement(ComboDash, {
          view: liveView(simulator, { inputs: { gear } }),
          sectors: null,
          pit: null,
          unitSystem: "metric",
        }),
      ),
    );

    expect(markup).toContain(`class="text-app-instrument-primary font-black leading-none">${label}</div>`);
  });

  test("keeps unavailable combo tire channels visibly unavailable", () => {
    const markup = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(ComboDash, {
          view: liveView("acc"),
          sectors: null,
          pit: null,
          unitSystem: "metric",
        }),
      ),
    );

    expect(markup).not.toContain("0.0psi");
    expect(markup).not.toContain("B:0");
    expect(markup).toContain("—");
  });

  test("shows canonical litre fuel without inventing unavailable capacity", () => {
    const markup = renderToStaticMarkup(
      createElement(FuelGauge, {
        view: liveView("iracing", { fuel: { amount: 40 } }),
      }),
    );

    expect(markup).toContain("Fuel 40.0L");
    expect(markup).toContain("Fuel capacity unavailable");
    expect(markup).not.toContain("width:40%");
  });

  test("uses canonical litre capacity for fuel fill", () => {
    const markup = renderToStaticMarkup(
      createElement(FuelGauge, {
        view: liveView("acc", { fuel: { amount: 40, capacity: 100 } }),
      }),
    );

    expect(markup).toContain("Fuel 40.0L");
    expect(markup).toContain("width:40%");
  });

  test("keeps unavailable fuel distinct from legitimate zero", () => {
    const unavailable = renderToStaticMarkup(
      createElement(FuelGauge, {
        view: liveView("acc", { fuel: {} }),
      }),
    );
    const empty = renderToStaticMarkup(
      createElement(FuelGauge, {
        view: liveView("acc", { fuel: { amount: 0, capacity: 100 } }),
      }),
    );

    expect(unavailable).toContain("Fuel —");
    expect(unavailable).toContain("Fuel unavailable");
    expect(empty).toContain("Fuel 0.0L");
    expect(empty).toContain("width:0%");
  });

  test("renders changing semantic iRacing fuel as a visible fill bar", () => {
    const full = renderToStaticMarkup(
      createElement(FuelGauge, {
        view: liveView("iracing", { fuel: { amount: 100, capacity: 100 } }),
      }),
    );
    const used = renderToStaticMarkup(
      createElement(FuelGauge, {
        view: liveView("iracing", { fuel: { amount: 60, capacity: 100 } }),
      }),
    );

    expect(full).toContain("Fuel 100.0L");
    expect(full).toContain("width:100%");
    expect(used).toContain("Fuel 60.0L");
    expect(used).toContain("width:60%");
    expect(used).toContain("background-color:");
  });

  test("forwards available AMS2 pressures into the combo dash tire grid", () => {
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(ComboDash, { sectors: null, pit: null, unitSystem: "metric", view: liveView("ams2", {
        tires: { pressurePsi: { fl: 25.32, fr: 26.04, rl: 25.7, rr: 25.9 } },
      }) })));
    expect(markup).toContain("25.3");
    expect(markup).toContain("26.0");
    expect(markup).toContain("psi");
  });

  test("scales pit crew semantic pedal inputs from 0–255 to percentages", () => {
    const markup = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(LiveTelemetry, {
          mode: "pitcrew",
          view: liveView("iracing", { inputs: { throttle: 64, brake: 32, gear: 3 } }),
        }),
      ),
    );

    expect(markup).toContain("width:25.098039215686274%");
    expect(markup).toContain("width:12.549019607843137%");
    expect(markup).not.toContain("width:6400%");
    expect(markup).not.toContain("width:3200%");
  });

  test("renders ACC and F1 pit fuel through simulator metadata", () => {
    const accMarkup = renderToStaticMarkup(
      createElement(PitEstimate, {
        view: fakeAccSemanticFixture.view,
        pit: fakePit,
      }),
    );
    const f1Markup = renderToStaticMarkup(
      createElement(PitEstimate, {
        view: fakeF1SemanticFixture.view,
        pit: fakePit,
      }),
    );

    expect(fakeAccSemanticFixture.view.fuel.capacity).toBe(120);
    expect(accMarkup).not.toContain("Fuel capacity unavailable");
    expect(accMarkup).toContain(`>${fakeAccPacket.Fuel.toFixed(1)}<`);
    expect(accMarkup).toContain("15.2 laps remaining");
    expect(accMarkup).not.toContain(">%</span>");
    expect(fakeF1SemanticFixture.view.fuel.amount).toBeGreaterThan(0);
    expect(fakeF1SemanticFixture.view.fuel.amount).toBeLessThanOrEqual(1);
    expect(f1Markup).toContain(">39<");
    expect(f1Markup).toContain("15.2 laps remaining");
    expect(f1Markup).not.toContain(">%</span>");
    expect(f1Markup).not.toContain("4250%");
  });

  test("renders canonical surface values and preserves supported zero", () => {
    const accView = liveView("acc", {
      tires: {
        onRumbleStrip: { fl: 1, fr: 0, rl: 0, rr: 0 },
        puddleDepth: { fl: 0, fr: 0.4, rl: 0, rr: 0 },
      },
    });
    const fmView = liveView("fm-2023", {
      tires: {
        onRumbleStrip: { fl: 0, fr: 0, rl: 0, rr: 0 },
        puddleDepth: { fl: 0, fr: 0, rl: 0, rr: 0 },
      },
      competitors: [{ pitStatus: "in_pit" }],
    });

    const accMarkup = renderToStaticMarkup(createElement(SurfaceConditions, { view: accView }));
    const fmMarkup = renderToStaticMarkup(createElement(SurfaceConditions, { view: fmView }));
    const pitMarkup = renderToStaticMarkup(createElement(PitEstimate, { view: fmView, pit: null }));
    expect(accMarkup).toContain("Surface");
    expect(accMarkup).toContain("CURB");
    expect(accMarkup).toContain("WET");
    expect(fmMarkup).toContain("Surface");
    expect(fmMarkup).toContain("—");
    expect(pitMarkup).not.toContain("IN PIT");
  });

  test("omits surface widget when canonical values are unavailable", () => {
    const markup = renderToStaticMarkup(
      createElement(SurfaceConditions, {
        view: liveView("f1-2025", { tires: {} }),
      }),
    );
    expect(markup).toBe("");
  });

  test.each([[-127, -20], [0, 0], [127, 20]])("AC EVO Car layout steering input %i turns only the front tires", (Steer, degrees) => {
    const markup = renderTireDiagram(packet("ac-evo", { Steer }));
    const wheelAngles = Array.from(markup.matchAll(/<svg\b[^>]*aria-label="(FL|FR|RL|RR) [^"]*"[^>]*>\s*<g(?: transform="rotate\((-?[\d.]+), [^"]+\)")?>/g))
      .map(([, wheel, angle]) => [wheel, Number(angle ?? 0)]);
    expect(wheelAngles).toEqual([["FL", degrees], ["FR", degrees], ["RL", 0], ["RR", 0]]);
  });

  test("AC EVO suspension bars recolor around the parked height without moving", () => {
    const travelM = [-0.0344, -0.0388, -0.0195, 0.03];
    const norm = travelM.map((travel) => 0.5 + travel / 0.1);
    const bars = (suspensionIdle: SuspensionIdle | null) => {
      const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TireDiagram, {
        frame: semanticFrame({ "suspension.suspension-travel-m": travelM, "suspension.norm-suspension-travel": norm }), gameId: "ac-evo", suspensionIdle,
      })));
      return Array.from(markup.matchAll(/style="background-color:([^;"]+);((?:top|bottom):50%;height:[^;"]+)"/g), ([, color, geometry]) => ({ color, geometry }));
    };
    const uncalibrated = bars(null);
    const calibrated = bars({ travelM: [-0.0344, -0.0388, -0.0195, -0.0157], norm: [0.156, 0.112, 0.305, 0.343] });
    expect(uncalibrated.map(({ color }) => color)).toEqual(["var(--operating-cold)", "var(--operating-cold)", "var(--operating-cold)", "var(--severity-nominal)"]);
    expect(calibrated.map(({ color }) => color)).toEqual(["var(--severity-nominal)", "var(--severity-nominal)", "var(--severity-nominal)", "var(--severity-critical)"]);
    expect(calibrated.map(({ geometry }) => geometry)).toEqual(uncalibrated.map(({ geometry }) => geometry));
  });

  test("keeps semantic tire diagram independent from raw surface fields", () => {
    const value = packet("f1-2025", {
      BrakeTempFrontLeft: 0,
      BrakeTempFrontRight: 0,
      BrakeTempRearLeft: 0,
      BrakeTempRearRight: 0,
      WheelOnRumbleStripFL: 1,
      WheelInPuddleDepthFR: 0.4,
    });
    const tireMarkup = renderTireDiagram(value);
    const brakeMarkup = renderTireAnalysis(value);
    expect(brakeMarkup).not.toContain("Brake");
    expect(tireMarkup).toContain("BRK 0°");
    expect(tireMarkup).not.toContain("CURB");
    expect(tireMarkup).not.toContain("WET");
  });

  test("matches main front-channel gates for brake and pressure rows", () => {
    const markup = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(AnalyseTireWheelsPanel, {
          frame: semanticFrame({
            "tire.temperature.surface.representative": [90, 90, 90, 90],
            "tires.tire-wear": [0.1, 0.1, 0.1, 0.1],
            "tires.wheel-rotation-speed": [100, 100, 100, 100],
            "brakes.brake-temp": [0, 0, 300, 310],
            "tires.tire-pressure": [0, 0, 23.5, 24],
          }),
          gameId: "f1-2025",
          units,
          wearRate: null,
        }),
      ),
    );

    expect(markup).not.toContain(">Brake<");
    expect(markup).not.toContain(">Pressure<");
  });

  test("does not fabricate suspension compression from unavailable normalized channels", () => {
    const markup = renderToStaticMarkup(
      createElement(AnalyseSuspensionPanel, {
        frame: f1ParityFrame,
        gameId: "f1-2025",
      }),
    );
    expect(markup).toContain("20mm");
    expect(markup).toContain(">—</span>");
  });
  test("hides balance and slip ratio when canonical channels are invalid", () => {
    const frame = {
      ...semanticFrame({
        "motion.speed": 30,
        "motion.acceleration-x": -9.81,
        "motion.angular-velocity-y": 0.6,
        "tires.wheel-rotation-speed": [100, 100, 100, 100],
        "tires.tire-slip-ratio": null,
        "tires.tire-slip-angle": null,
      }),
      states: { "tires.tire-slip-ratio": "invalid", "tires.tire-slip-angle": "invalid" },
    };
    const markup = renderToStaticMarkup(createElement(AnalyseDynamicsPanel, { frame, gameId: "acc", units: parityUnits }));
    expect(markup).toMatch(/Balance[\s\S]*>—</);
    expect(markup).toMatch(/Ratio[\s\S]*>—</);
  });

  test("renders native F1 percentage and ACC fractional brake bias correctly", () => {
    const f1 = renderToStaticMarkup(createElement(AnalyseDynamicsPanel, { frame: semanticFrame({ "brakes.brake-bias": 58 }), gameId: "f1-2025", units: parityUnits }));
    const acc = renderToStaticMarkup(createElement(AnalyseDynamicsPanel, { frame: semanticFrame({ "brakes.brake-bias": 0.58 }), gameId: "acc", units: parityUnits }));
    expect(f1).toContain(">58.0%</span>");
    expect(acc).toContain(">58.0%</span>");
    expect(f1).not.toContain("5800.0%");
  });

  test("renders canonical Forza tire values in selected display unit", () => {
    const fmUnits = {
      ...parityUnits,
      temp: celsiusToFahrenheit,
      tempLabel: "°F",
      temperatureUnit: "F",
    };
    const frame = semanticFrame({
      "motion.speed": 30,
      "motion.acceleration-x": 0,
      "motion.acceleration-z": 0,
      "motion.angular-velocity-y": 0,
      "tire.temperature.surface.representative": [100, 90, 80, 70],
      "tires.wheel-rotation-speed": [1, 1, 1, 1],
      "tires.tire-wear": [0, 0, 0, 0],
      "tires.tire-combined-slip": [0, 0, 0, 0],
      "tires.tire-slip-ratio": [0, 0, 0, 0],
      "tires.normalized-tire-slip-angle": [0, 0, 0, 0],
    });
    const wheelMarkup = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(AnalyseTireWheelsPanel, {
          frame,
          gameId: "fm-2023",
          units: fmUnits,
          wearRate: null,
        }),
      ),
    );
    const dynamicsMarkup = renderToStaticMarkup(
      createElement(AnalyseDynamicsPanel, {
        frame,
        gameId: "fm-2023",
        units: fmUnits,
      }),
    );
    expect(wheelMarkup).toContain("212°F");
    expect(wheelMarkup).not.toContain("212°C");
    expect(dynamicsMarkup).toContain(">OPT</span>");
    expect(dynamicsMarkup).not.toContain(">OVER</span>");
  });

  test("omits unavailable iRacing engine and continuous tire charts", () => {
    const iracingView = liveView("iracing", {
      tires: {
        suspensionTravelM: { fl: 0.04, fr: 0.04, rl: 0.04, rr: 0.04 },
      },
      race: { pitStatus: "pit_lane" },
    });
    const pit: LivePitData = {
      ...EMPTY_RACE_FINISH,
      fuelPerLap: 2,
      fuelLapsRemaining: 10,
      currentLapFuelUsed: 1,
      tireLapsToBad: 5,
      tireLapsToCritical: 8,
      tireEstimates: {
        toCliff: [5, 5, 5, 5],
        toDead: [8, 8, 8, 8],
        wearPerLap: [0.099, 0.099, 0.099, 0.099],
      },
      tireWearPerLap: 0.099,
      pitInLaps: 5,
      limitedBy: "tires",
      trackLength: 4000,
      estimateSource: "session",
      cliffPct: 60,
      deadPct: 20,
      tireLapsRemaining: 5,
    };
    const chartsMarkup = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TelemetryCharts, { view: iracingView })));
    const pitMarkup = renderToStaticMarkup(createElement(PitEstimate, { view: iracingView, pit }));
    const tireMarkup = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TireDiagram, { view: iracingView })));
    const weatherMarkup = renderToStaticMarkup(createElement(LiveTrackConditions, { view: null }));

    expect(renderToStaticMarkup(createElement(PowerTorque, { view: iracingView }))).toContain("flex justify-center gap-2");
    expect(weatherMarkup).toBe("");
    expect(chartsMarkup).toContain("Speed");
    expect(tireMarkup).not.toContain("Last pit temp 0");
    expect(tireMarkup).not.toContain("Last pit health 100%");
    expect(chartsMarkup).toContain("Throttle / Brake");
    expect(chartsMarkup).not.toContain("Combined Slip");
    expect(chartsMarkup).not.toContain("Tire Temp");
    expect(chartsMarkup).not.toContain("Tire Wear");
    expect(chartsMarkup).not.toContain("Slip Angle");
    expect(chartsMarkup).not.toContain("Slip Ratio");
    expect(chartsMarkup).not.toContain("Suspension");
    expect(tireMarkup).toContain("Last pit health");
    expect(tireMarkup).toContain("40mm");
    expect(tireMarkup).not.toContain("0.0°");
    expect(tireMarkup).not.toContain("-100%");
    expect(tireMarkup).not.toContain("LOCK");
    expect(pitMarkup).toContain("Limited by tires");
    expect(pitMarkup).not.toContain("9.9%");
  });
  test("keeps Analyse Data panel main row and section parity", () => {
    const markup = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(AnalyseDataContent, {
          packetNumber: 1,
          currentFrame: f1ParityFrame,
          startFuel: 0.8,
          gameId: "f1-2025",
          units: parityUnits,
          wearRate: { FL: 0.1, FR: 0.2, RL: 0.3, RR: 0.4 },
        }),
      ),
    );
    expect(markup.indexOf("Brake")).toBeLessThan(markup.indexOf("Steer"));
    expect(markup.indexOf("Slip")).toBeLessThan(markup.indexOf("Wheels"));
    expect(markup.indexOf("Wheels")).toBeLessThan(markup.lastIndexOf("Suspension"));
    expect(markup.lastIndexOf("Suspension")).toBeLessThan(markup.indexOf("DRS / ERS"));
    expect((markup.match(/Grip Ask/g) ?? []).length).toBe(1);
    expect(markup).toContain(">8%</span>");
    expect(markup).not.toContain(">84%</span>");
    expect(markup).toContain(">-0%</span>");
    expect(markup).not.toContain(">10%</span>");
    expect(markup).not.toContain("Lateral slip");
    expect(markup).toContain("Deployed");
    expect(markup).toContain("Harvested");
    expect(markup).toContain("Mode");
    expect(markup).toContain("100.0");
    expect(markup).toContain("90.0%");
    expect(markup).toContain("500°C");
    expect(markup).toContain("Pressure (psi)");
    expect(markup).toContain(">24.0</span>");
    expect(markup).toContain("20mm");
    expect(markup.match(/>—</g) ?? []).toHaveLength(2);
  });

  test("renders supported panel values and unavailable dialog trigger", () => {
    for (const gameId of ["acc", "ac-evo"] as const) {
      const markup = renderToStaticMarkup(
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(AnalyseDataContent, {
            packetNumber: 1,
            currentFrame: f1ParityFrame,
            startFuel: 0.8,
            gameId,
            units: parityUnits,
            wearRate: { FL: 0.1, FR: 0.2, RL: 0.3, RR: 0.4 },
          }),
        ),
      );

      expect(markup, gameId).toContain("60.0%");
      expect(markup, gameId).toContain("Rotation /s");
      if (gameId === "ac-evo") expect(markup, gameId).toContain("Wear /s");
      expect(markup, gameId).toContain("500°C");
      expect(markup, gameId).toContain("Pressure (psi)");
      expect(markup, gameId).toContain(">24.0</span>");
      expect(markup, gameId).not.toContain("Unavailable in Analyse");
      expect(markup, gameId).toContain("aria-label=\"Unavailable features in Analyse\"");
      expect(markup.match(/>—</g) ?? [], gameId).toHaveLength(gameId === "acc" ? 12 : 0);
    }
  });

  test("copies complete cursor data as JSON with packet number", () => {
    const text = buildAnalyseClipboardJson({ frame: f1ParityFrame, packetNumber: 17 });
    expect(JSON.parse(text)).toEqual({
      packetNumber: 17,
      values: f1ParityFrame.values,
      states: f1ParityFrame.states,
      freshness: f1ParityFrame.freshness,
    });
  });
  test("treats ACC temperature as one core channel", () => {
    const frame = semanticFrame({
      ...f1ParityFrame.values,
      "tire.temperature.surface.representative": undefined,
      "tire.temperature.core": [81, 82, 83, 84],
    });
    const chartData = buildChartData([frame], "tire.temperature.core");
    expect(chartData?.tireTempFL).toEqual([81]);
    expect(chartData?.tireTempRR).toEqual([84]);
    expect(chartData?.tireCoreTempFL).toBeUndefined();

    const markup = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(AnalyseTireWheelsPanel, {
          frame,
          gameId: "acc",
          units: parityUnits,
          wearRate: null,
        }),
      ),
    );
    expect(markup).toContain("81°C");
    expect(markup).not.toContain(">Surface<");
  });


  test("renders catalog-backed wheel and vehicle surface rows", () => {
    const fm = renderToStaticMarkup(
      createElement(AnalyseDynamicsPanel, {
        frame: semanticFrame({
          "motion.speed": 30,
          "inputs.steer": 0,
          "tires.wheel-rotation-speed": [100, 101, 102, 103],
          "tires.tire-combined-slip": [0, 0, 0, 0],
          "tires.tire-slip-ratio": [0, 0, 0, 0],
          "tires.normalized-tire-slip-angle": [0, 0, 0, 0],
          "tires.wheel-on-rumble-strip": [true, false, false, false],
          "tires.wheel-in-puddle-depth": [0, 0.4, 0, 0],
        }),
        gameId: "fm-2023",
        units: parityUnits,
      }),
    );
    expect(fm.indexOf("CURB")).toBeLessThan(fm.indexOf("Slip"));
    expect(fm).toContain("GRIP");
    const iracing = renderToStaticMarkup(createElement(AnalyseDynamicsPanel, { frame: semanticFrame({ "identity.player-track-surface": 1 }), gameId: "iracing", units: parityUnits }));
    expect(iracing.indexOf("Pit stall")).toBeLessThan(iracing.indexOf("Slip"));
  });
  test("renders Forza angle from normalized slip-angle binding", () => {
    const markup = renderToStaticMarkup(
      createElement(AnalyseDynamicsPanel, {
        frame: {
          values: {
            "motion.speed": 30,
            "tires.tire-slip-ratio": [0, 0, 0, 0],
            "tires.normalized-tire-slip-angle": [0.1, 0.1, 0.1, 0.1],
          },
          states: { "tires.tire-slip-angle": "missing" },
          freshness: {},
        },
        gameId: "fm-2023",
        units: parityUnits,
      }),
    );
    expect(markup).toContain("5.7°");
  });
  test("keeps dynamics metrics out of compact cursor summary", () => {
    const markup = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(MetricsPanel, {
          frame: semanticFrame({
            "motion.speed": 30,
            "inputs.accel": 128,
            "inputs.brake": 0,
            "inputs.steer": 0,
            "inputs.gear": 3,
            "engine.current-engine-rpm": 4_000,
            "tires.normalized-tire-slip-angle": [0.1, 0.1, 0.1, 0.1],
            "tires.tire-combined-slip": [0.2, 0.2, 0.2, 0.2],
            "suspension.suspension-travel-m": [0.04, 0.04, 0.04, 0.04],
          }),
          gameId: "fm-2023",
        }),
      ),
    );
    expect(markup).toContain("Speed");
    expect(markup).not.toContain("Lateral slip");
    expect(markup).not.toContain("Grip Ask");
    expect(markup).not.toContain("Suspension");
  });
  test("shows LMU electronics settings and activation without treating zero or false as missing", () => {
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(MetricsPanel, {
        gameId: "lmu",
        frame: semanticFrame({
          "electronics.traction-control-level": 4,
          "electronics.abs-level": 3,
          "electronics.tc-active": true,
          "electronics.abs-active": false,
          "electronics.tc-cut-level": 0,
          "electronics.motor-map": 2,
        }),
      })));
    const text = markup.replace(/<[^>]*>/g, "");
    expect(text).toContain(`${m.lmu_channel_electronics_traction_control_level()}4`);
    expect(text).toContain("ABS level3");
    expect(text).toContain(`${m.lmu_channel_electronics_tc_active()}${m.lmu_state_active()}`);
    expect(text).toContain(`${m.lmu_channel_electronics_abs_active()}${m.lmu_state_inactive()}`);
    expect(text).toContain(`${m.lmu_channel_electronics_tc_cut_level()}0`);
    expect(text).toContain("Motor map2");
    expect(markup).not.toContain("data-lmu-native-state");
  });
  test("does not display missing, invalid or stale LMU electronics as current measurements", () => {
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(MetricsPanel, {
        gameId: "lmu",
        frame: {
          values: {
            "electronics.traction-control-level": 4,
            "electronics.abs-level": NaN,
            "electronics.tc-active": true,
            "electronics.abs-active": false,
            "electronics.tc-cut-level": 2,
          },
          states: { "electronics.traction-control-level": "missing", "electronics.tc-active": "invalid" },
          freshness: { "electronics.abs-active": "stale", "electronics.tc-cut-level": "stale" },
        },
      })));
    const text = markup.replace(/<[^>]*>/g, "");
    for (const label of [m.lmu_channel_electronics_traction_control_level(), m.lmu_channel_electronics_abs_level(), m.lmu_channel_electronics_tc_active(), m.lmu_channel_electronics_abs_active(), m.lmu_channel_electronics_tc_cut_level(), m.lmu_channel_electronics_motor_map()]) {
      expect(text).toContain(`${label}—`);
    }
  });
  test("shows best lap and only same-distance live delta", () => {
    const view = liveView("f1-2025", { timing: { currentLapS: 30.793, lastLapS: 97.729, bestLapS: 94.023 } });
    const unavailable = renderToStaticMarkup(createElement(LapTimes, { view }));
    expect(unavailable).toContain("1:34.023");
    expect(unavailable).toContain("Est. Lap");
    expect(unavailable).not.toContain("+3.706");
    expect(unavailable).not.toContain("+97.729");
    expect(unavailable).toContain("--:--.---");

    const sectors = { estimatedLap: 93.5, deltaToBest: -0.523 } as LiveSectorData;
    const available = renderToStaticMarkup(createElement(LapTimes, { view, sectors }));
    expect(available).toContain("Est. Lap");
    expect(available).toContain("1:33.500");
    expect(available).toContain("-0.523");
  });
  test("falls back to sector lap times when native timing channels are absent", () => {
    const view = liveView("ac-evo");
    const sectors = {
      estimatedLap: 93.5, deltaToBest: -0.523, lastLapTime: 97.729, bestLapTime: 94.023,
    } as LiveSectorData;
    const markup = renderToStaticMarkup(createElement(LapTimes, { view, sectors }));
    expect(markup).toContain("1:37.729");
    expect(markup).toContain("1:34.023");
    expect(markup).toContain("Est. Lap");
    expect(markup).toContain("-0.523");
  });
});

test("AMS2 keeps suspension travel visible without claiming a load distribution",()=>{
  const view=liveView("ams2",{tires:{suspensionTravelM:{fl:.017,fr:.028,rl:.026,rr:.036}}});
  const markup=renderToStaticMarkup(createElement(QueryClientProvider,{client:new QueryClient()},createElement(TireDiagram,{view})));
  expect(markup).toContain("17mm");expect(markup).toContain("36mm");
  expect(markup).toContain("<canvas");expect(markup).toContain("Compression bias");
  expect(markup).not.toContain("Load</span>");
});


test("AMS2 suspension display balances both axes without implying wheel load", () => {
  // The bias points at the side with less travel (the compressed side): forward/left here, rearward/right below.
  expect(suspensionTravelBias([.017, .017, .036, .036])?.longitudinal).toBeLessThan(0);
  expect(suspensionTravelBias([.050, .050, .010, .010])?.longitudinal).toBeGreaterThan(0);
  expect(suspensionTravelBias([.020, .040, .020, .040])?.lateral).toBeLessThan(0);
  expect(suspensionTravelBias([.040, .020, .040, .020])?.lateral).toBeGreaterThan(0);
  expect(suspensionTravelBias([.02, .02, .02, .02])).toEqual({ lateral: 0, longitudinal: 0 });
  expect(suspensionTravelBias([.01, undefined, .01, .01])).toBeNull();
});

for (const adapter of [getGame("ams2")]) {
  test(`${adapter.id} Analyse requests and resolves both G-force axes`, () => {
    const ids = analyseSemanticIds(adapter);
    expect(ids).toContain("motion.acceleration-x");
    expect(ids).toContain("motion.acceleration-z");
    const values = Object.fromEntries(ids.map(id => [id,
      id === "motion.acceleration-x" ? 4.905 : id === "motion.acceleration-z" ? -9.81 : null]));
    const markup = renderToStaticMarkup(createElement(GForceCircle, { frame: semanticFrame(values) }));
    expect(markup).toContain("-0.5");
    expect(markup).toContain("1.0");
    expect(markup).not.toContain("—");
  });
}
describe("position-dependent 3D features", () => {
  test("disables world-position overlays for iRacing without affecting other games", () => {
    for (const feature of ["track", "racingLine", "trails", "inputs"] as const) {
      expect(supportsPositionDependentSceneFeature("iracing", feature)).toBe(false);
      expect(supportsPositionDependentSceneFeature("ac-evo", feature)).toBe(true);
    }
  });
});

describe("LMU replay energy and brake migration", () => {
  const ids = ["fuel.state-of-charge", "fuel.virtual-energy", "diagnostics.regen-kw", "diagnostics.migration"] as const;
  const labels = [m.lmu_channel_fuel_state_of_charge, m.lmu_channel_fuel_virtual_energy, m.lmu_channel_diagnostics_regen_kw, m.lmu_channel_diagnostics_migration];
  const render = (frame: SemanticAnalysisFrame) => renderToStaticMarkup(
    createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(AnalyseDataContent, {
        currentFrame: frame, packetNumber: 1, startFuel: undefined,
        gameId: "lmu", units: parityUnits, wearRate: null,
      })),
  ).replace(/<[^>]*>/g, "");

  test.each([
    { charge: 72, energy: 0.63, regen: -80, migration: 3, shown: ["72.0%", "63.0%", "-80.0 kW", "3"] },
    { charge: 0, energy: 0, regen: 0, migration: 0, shown: ["0.0%", "0.0%", "0.0 kW", "0"] },
    { charge: 100, energy: 1, regen: 45.5, migration: 10, shown: ["100.0%", "100.0%", "45.5 kW", "10"] },
  ])("keeps charge, virtual energy, signed regen and migration distinct: %j", ({ charge, energy, regen, migration, shown }) => {
    const text = render(semanticFrame(Object.fromEntries(ids.map((id, i) => [id, [charge, energy, regen, migration][i]]))));
    for (const [i, label] of labels.entries()) {
      expect(text).toContain(`${label()}${shown[i]}`);
    }
  });

  test.each([
    { state: "missing" }, { state: "invalid" }, { state: "not-applicable" },
    { freshness: "stale" }, { value: null }, { value: undefined }, { value: NaN }, { value: Infinity },
    { value: false }, { value: "72" },
  ])("does not present unavailable readings as measurements: %j", (availability) => {
    const text = render({
      values: Object.fromEntries(ids.map((id) => [id, "value" in availability ? availability.value : 1])),
      states: Object.fromEntries(ids.map((id) => [id, "state" in availability ? availability.state : undefined])),
      freshness: Object.fromEntries(ids.map((id) => [id, "freshness" in availability ? availability.freshness : undefined])),
    });
    for (const label of labels) {
      expect(text).toContain(`${label()}—`);
    }
  });
});
