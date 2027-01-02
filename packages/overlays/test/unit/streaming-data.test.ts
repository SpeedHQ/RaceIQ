import { describe, expect, it } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { isUndamaged } from "@raceiq/frontend-pure/car-damage";
import { buildLiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { convertPressure, projectOverlayData } from "../../ui/lib/streaming-data";
import type { OverlayConfig } from "../../ui/lib/streaming-config";

initGameAdapters();

const config: OverlayConfig = { widget: "driving", unit: "metric" };
function makeSchema(ids: string[], game: GameId = "acc", units: Record<string, string> = {}): LiveTelemetrySchemaMessageV1 {
  return { type: "telemetry-schema", protocolVersion: 1, schemaId: "schema", simulator: game, catalogVersion: "v", catalogHash: "h", catalogSchemaVersion: "1", parserVersion: "p", resolverVersion: "r", derivationVersion: "d", definitions: ids.map((semanticId) => ({ semanticId, unit: units[semanticId] ?? null, mappingStatus: "direct", schemaVersion: "1", limitations: [] })) };
}
function makeFrame(schema: LiveTelemetrySchemaMessageV1, values: unknown[], context: LiveTelemetryFrameMessageV1["context"] = {}, sequence = 1): LiveTelemetryFrameMessageV1 {
  return { type: "telemetry-frame", protocolVersion: 1, schemaId: schema.schemaId, streamId: "stream", sessionId: 1, sequence, observedAt: { domain: "session", milliseconds: sequence }, receivedAtMs: sequence, values: values as never[], context };
}
function project(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1, age = 0, unit: OverlayConfig["unit"] = "metric") {
  return projectOverlayData(schema, frame, buildLiveTelemetryView(schema, frame) ?? null, true, age, { widget: "driving", unit });
}

describe("streaming data", () => {
  it("projects converted driving values and ComboDash gears", () => {
    const schema = makeSchema(["motion.speed", "inputs.gear", "engine.current-engine-rpm", "engine.engine-max-rpm", "inputs.accel", "inputs.brake"], "acc", { "inputs.accel": "0–255", "inputs.brake": "ratio" });
    const frame = makeFrame(schema, [50, 4, 8000, 10000, 127.5, 0]);
    expect(project(schema, frame)).toMatchObject({ speed: 180, speedUnit: "km/h", gear: "4", rpm: 8000, rpmFraction: 0.8, throttlePct: 50, brakePct: 0 });
    expect(project(schema, makeFrame(schema, [50, 0, 0, 10000, 0, 0]))).toMatchObject({ speed: 180, gear: "R", rpm: 0, rpmFraction: 0, throttlePct: 0, brakePct: 0 });
    expect(project(schema, makeFrame(schema, [50, 1, 0, 0, 0, 0]))).toMatchObject({ gear: "1", rpm: 0, rpmFraction: undefined });
    expect(project(schema, frame, 0, "imperial")).toMatchObject({ speed: 112, speedUnit: "mph" });
  });

  it("shows iRacing tire health from the last pit reading and never from the live wear channel", () => {
    const schema = makeSchema(["tires.tire-wear"], "iracing");
    const wheels = { fl: 0.25, fr: null, rl: 0.5, rr: 0 };
    const tires = project(schema, makeFrame(schema, [null], { lastPitTires: { wear: { wheels, unchangedForMs: 120_000 } } })).tires;
    expect(tires?.lastPitUnchangedForMs).toBe(120_000);
    expect(tires?.wheels.fl.healthPct).toBe(75);
    expect(tires?.wheels.fr.healthPct).toBeUndefined();
    expect(tires?.wheels.rl.healthPct).toBe(50);
    expect(tires?.wheels.rr.healthPct).toBe(100);

    const withheld = project(schema, makeFrame(schema, [[0.1, 0.1, 0.1, 0.1]], { lastPitTires: {} }));
    expect(withheld.tires).toBeUndefined();
    expect(withheld.tiresDataStatus).toBe("waiting");
  });

  it("supports percentage and ratio pedal units and withholds unknown units", () => {
    const percent = makeSchema(["inputs.accel", "inputs.brake"], "acc", { "inputs.accel": "%", "inputs.brake": "ratio" });
    expect(project(percent, makeFrame(percent, [50, 0.5]))).toMatchObject({ throttlePct: 50, brakePct: 50 });
    const unknown = makeSchema(["inputs.accel"], "acc", { "inputs.accel": "raw" });
    expect(project(unknown, makeFrame(unknown, [128])).throttlePct).toBeUndefined();
  });
  it("projects fresh clutch inputs with normalized pedal units and frame identity", () => {
    const ratio = makeSchema(["inputs.clutch"], "acc", { "inputs.clutch": "ratio" });
    const ratioFrame = makeFrame(ratio, [0.5], {}, 7);
    expect(project(ratio, ratioFrame)).toMatchObject({
      clutchPct: 50,
      inputFrame: { streamId: "stream", sessionId: 1, sequence: 7 },
    });

    const percent = makeSchema(["inputs.clutch"], "acc", { "inputs.clutch": "%" });
    expect(project(percent, makeFrame(percent, [125])).clutchPct).toBe(100);
    expect(project(percent, makeFrame(percent, [-25])).clutchPct).toBe(0);

    const bytes = makeSchema(["inputs.clutch"], "acc", { "inputs.clutch": "0-255" });
    expect(project(bytes, makeFrame(bytes, [127.5])).clutchPct).toBe(50);
    const unknown = makeSchema(["inputs.clutch"], "acc", { "inputs.clutch": "raw" });
    expect(project(unknown, makeFrame(unknown, [128])).clutchPct).toBeUndefined();
    expect(project(makeSchema([]), makeFrame(makeSchema([]), [])).clutchPct).toBeUndefined();

    const stale = makeFrame(ratio, [0.5]);
    expect(project(ratio, { ...stale, freshness: { 0: "stale" } } as LiveTelemetryFrameMessageV1).clutchPct).toBeUndefined();
  });
  it("projects steering as signed percent of the game's steering range", () => {
    const schema = makeSchema(["inputs.steer"], "acc");
    expect(project(schema, makeFrame(schema, [63.5])).steerPct).toBe(50);
    expect(project(schema, makeFrame(schema, [-127])).steerPct).toBe(-100);
    expect(project(schema, makeFrame(schema, [-128])).steerPct).toBe(-100);
    expect(project(schema, makeFrame(schema, [0])).steerPct).toBe(0);
    expect(project(makeSchema([]), makeFrame(makeSchema([]), [])).steerPct).toBeUndefined();
  });


  it("clears values for disconnect, mismatch, and stale frames while accepting the 2000ms boundary", () => {
    const schema = makeSchema(["motion.speed", "race.race-position", "race.competitor.position"], "f1-2025");
    const frame = makeFrame(schema, [50, 2, [1, 2]]);
    const view = buildLiveTelemetryView(schema, frame)!;
    expect(projectOverlayData(schema, frame, view, true, 2000, config)).toMatchObject({ status: "live", speed: 180 });
    const stale = projectOverlayData(schema, frame, view, true, 2001, config);
    expect(stale.status).toBe("stale");
    expect(stale).not.toHaveProperty("speed");
    expect(stale.standings).toEqual([]);
    expect(projectOverlayData(schema, frame, view, false, 0, config)).toMatchObject({ status: "disconnected", standings: [] });
    expect(projectOverlayData({ ...schema, schemaId: "other" }, frame, view, true, 0, config).status).toBe("waiting");
    expect(projectOverlayData(schema, { ...frame, sequence: 2 }, view, true, 0, config).status).toBe("waiting");
    expect(projectOverlayData(schema, { ...frame, streamId: "new-stream" }, view, true, 0, config).status).toBe("waiting");
    expect(projectOverlayData(schema, { ...frame, sessionId: 2 }, view, true, 0, config).status).toBe("waiting");
  });

  it("withholds sparse non-fresh channels independently", () => {
    const schema = makeSchema(["motion.speed", "inputs.gear"]);
    const frame = { ...makeFrame(schema, [50, 3]), states: { 0: "stale" } } as LiveTelemetryFrameMessageV1;
    expect(project(schema, frame)).toMatchObject({ speed: undefined, gear: "3" });
  });

  it("falls back to sector lap times when timing channels are absent", () => {
    const schema = makeSchema(["motion.speed"], "ac-evo");
    const frame = makeFrame(schema, [50], {
      sectors: { sectorCount: 3, currentSector: 1, currentTimes: [30.1, 0], lastTimes: [0, 0, 0], bestTimes: [0, 0, 0], lastLapTime: 97.729, bestLapTime: 94.023, estimatedLap: 93.5, deltaToBest: -0.523 } as never,
    });
    expect(project(schema, frame)).toMatchObject({ lastLapS: 97.729, bestLapS: 94.023, deltaToBestS: -0.523 });
  });

  it("requires a valid sector projection reference for delta, including zero", () => {
    const schema = makeSchema(["inputs.accel"]);
    const invalid = makeFrame(schema, [0], { sectors: { estimatedLap: 0, bestLapTime: 90, deltaToBest: 0 } as never });
    expect(project(schema, invalid).deltaToBestS).toBeUndefined();
    const negative = makeFrame(schema, [0], { sectors: { estimatedLap: 90, bestLapTime: 90, deltaToBest: -0.125 } as never });
    const zero = makeFrame(schema, [0], { sectors: { estimatedLap: 90, bestLapTime: 90, deltaToBest: 0 } as never });
    expect(project(schema, zero).deltaToBestS).toBe(0);
  });

  it("sorts unambiguous F1 standings and selects adjacent rows around player", () => {
    const schema = makeSchema(["race.race-position", "race.competitor.position", "race.competitor.driver-name", "timing.competitor.gap-to-leader"], "f1-2025");
    const values = [4, [7, 1, 4, 2, 6, 3, 5], ["Seven", "One", "Four", "Two", "Six", "Three", "Five"], [6, 0, 3, 1, 5, 2, 4]];
    const data = project(schema, makeFrame(schema, values));
    expect(data.standings.map((row) => row.position)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(data.nearby.map((row) => row.position)).toEqual([2, 3, 4, 5, 6]);
    expect(data.standings.find((row) => row.isPlayer)?.position).toBe(4);
    expect(data.standings[0]).toMatchObject({ sourceIndex: 1, name: "One", gapToLeaderS: 0 });
  });

  it("withholds ambiguous rows and nearby selection without a unique player row", () => {
    const schema = makeSchema(["race.race-position", "race.competitor.position"], "f1-2025");
    const duplicatePlayer = project(schema, makeFrame(schema, [2, [1, 2, 2]]));
    expect(duplicatePlayer.standings.map((row) => row.position)).toEqual([1]);
    expect(duplicatePlayer.nearby).toEqual([]);
    const absentPlayer = project(schema, makeFrame(schema, [8, [1, 2, 3, 4, 5, 6]]));
    expect(absentPlayer.nearby).toEqual([]);
  });

  it("projects race order without gaps for every game that reports competitor positions", () => {
    const indexes = [10, 11, 12];
    for (const game of ["iracing", "lmu"] as const) {
      const schema = makeSchema(["race.race-position", "race.competitor.position", "race.competitor.driver-name"], game);
      const data = project(schema, makeFrame(schema, [2, [3, 0, 1, 2], ["Three", "Pace Car", "One", "Me"]]));
      expect(data.raceDataStatus).toBe("available");
      expect(data.standings.map((row) => row.name)).toEqual(["One", "Me", "Three"]);
      expect(data.nearby.find((row) => row.isPlayer)?.name).toBe("Me");
      expect(data.standings.every((row) => row.gapToLeaderS === undefined)).toBe(true);
    }
    const accValues: Record<string, unknown> = {
      "race.race-position": 2, "identity.player-car-index": 12, "race.competitor.car-index": indexes, "race.competitor.driver-name": ["Three", "One", "Me"],
      "race.competitor.position": [3, 1, 2], "race.competitor.car-class-id": ["GT3", "GT3", "GT3"], "race.competitor.car-class-name": ["GT3", "GT3", "GT3"],
      "race.competitor.laps-complete": [4, 4, 4], "race.competitor.pit-status": ["out", "out", "out"], "race.competitor.connected": [true, true, true],
      "timing.competitor.last-lap-time": [100, 99, 99.5], "timing.competitor.last-lap-valid": [true, true, true],
    };
    const accSchema = makeSchema(Object.keys(accValues), "acc");
    const accFrame = makeFrame(accSchema, Object.values(accValues), { opponentSource: { state: "available" } as never });
    expect(project(accSchema, accFrame).standings.map((row) => row.name)).toEqual(["One", "Me", "Three"]);
    expect(project(accSchema, makeFrame(accSchema, Object.values(accValues))).raceDataStatus).toBe("waiting");
  });

  it("marks games without competitor positions unsupported rather than fabricating race order", () => {
    const acc = makeSchema([], "acc");
    expect(project(acc, makeFrame(acc, [])).raceDataStatus).toBe("unsupported");
    expect(project(acc, makeFrame(acc, [])).standings).toEqual([]);
  });
  it("projects native damage channels independently and distinguishes unsupported from waiting", () => {
    const accIds = ["front", "rear", "left", "right", "centre"].map((part) => `damage.car-damage-${part}`);
    const acc = makeSchema(accIds, "acc", Object.fromEntries(accIds.map((id) => [id, "unitless"])));
    const accData = project(acc, makeFrame(acc, [0, 49, 0, 12.9, 171.7]));
    expect(accData.damageDataStatus).toBe("available");
    expect(accData.damage).toEqual({ variant: "closed-wheel", front: 0, rear: 49, left: 0, right: 12.9, centre: 171.7 });
    expect(project(acc, makeFrame(acc, [undefined, undefined, undefined, undefined, undefined])).damageDataStatus).toBe("waiting");
    const f1Ids = ["damage.front-left-wing-damage", "damage.front-right-wing-damage", "damage.rear-wing-damage", "damage.floor-damage", "damage.diffuser-damage", "damage.sidepod-damage", "damage.tyres-damage", "damage.brakes-damage", "damage.engine-damage", "damage.drs-fault", "damage.ers-fault"];
    const f1 = makeSchema(f1Ids, "f1-2025");
    expect(project(f1, makeFrame(f1, [1, 2, 3, 4, 5, 6, [7, 8, 9, 10], [11, 12, 13, 14], 15, 1, 0])).damage).toMatchObject({
      variant: "open-wheel", frontLeftWingPct: 1, frontRightWingPct: 2, rearWingPct: 3, floorPct: 4, diffuserPct: 5, sidepodPct: 6,
      tyresPct: { fl: 7, fr: 8, rl: 9, rr: 10 }, brakesPct: { fl: 11, fr: 12, rl: 13, rr: 14 }, enginePct: 15, drsFault: 1, ersFault: 0,
    });
    const lmu = makeSchema(["damage.dent-severity"], "lmu", { "damage.dent-severity": "unitless" });
    const lmuData = project(lmu, makeFrame(lmu, [[0, 1, 0, 2, 0, 0, 1, 0]]));
    expect(lmuData.damageDataStatus).toBe("available");
    expect(lmuData.damage).toEqual({ variant: "closed-wheel", front: 0, rear: 0, left: 2, right: 1 });
    expect(project(lmu, makeFrame(lmu, [[]])).damageDataStatus).toBe("waiting");
    const lmuWheels = makeSchema(["damage.dent-severity", "tires.wheel-flat", "tires.wheel-detached"], "lmu");
    const wheelData = project(lmuWheels, makeFrame(lmuWheels, [[0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 0, 0], [1, 0, 0, 1]]));
    expect(wheelData.damage).toEqual({ variant: "closed-wheel", front: 0, rear: 0, left: 0, right: 0, wheels: { fl: "detached", fr: "flat", rl: "ok", rr: "detached" } });
    expect(wheelData.damage && isUndamaged(wheelData.damage)).toBe(false);
    const bothFlags = project(lmuWheels, makeFrame(lmuWheels, [[0, 0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 0], [1, 0, 0, 0]]));
    expect(bothFlags.damage).toMatchObject({ wheels: { fl: "detached", fr: "ok", rl: "ok", rr: "ok" } });
    const wheelsOnly = makeSchema(["tires.wheel-flat"], "lmu");
    const wheelsOnlyData = project(wheelsOnly, makeFrame(wheelsOnly, [[0, 0, 0, 0]]));
    expect(wheelsOnlyData.damageDataStatus).toBe("available");
    expect(wheelsOnlyData.damage && isUndamaged(wheelsOnlyData.damage)).toBe(true);
    expect(project(makeSchema([], "lmu"), makeFrame(makeSchema([], "lmu"), [])).damageDataStatus).toBe("unsupported");
    const unsupported = makeSchema(["damage.car-damage-front"], "fm-2023", { "damage.car-damage-front": "unitless" });
    expect(project(unsupported, makeFrame(unsupported, [8])).damageDataStatus).toBe("unsupported");
    const sparse = makeFrame(acc, [0, 10, 20, 30, 40]);
    sparse.freshness = { 1: "stale" };
    expect(project(acc, sparse).damage).toMatchObject({ front: 0, rear: undefined });
  });

  it("projects sector splits and rejects malformed sector layouts", () => {
    const schema = makeSchema(["motion.speed"], "acc");
    const sectors = { sectorCount: 3, currentSector: 1, currentTimes: [30.1, 0], lastTimes: [30.3, 31.1, 31.2], bestTimes: [30.1, 30.9, 31.0] };
    expect(project(schema, makeFrame(schema, [50], { sectors } as never)).sectors).toEqual({
      count: 3,
      current: 1,
      currentTimes: [30.1, undefined, undefined],
      lastTimes: [30.3, 31.1, 31.2],
      bestTimes: [30.1, 30.9, 31.0],
    });
    expect(project(schema, makeFrame(schema, [50], { sectors: { ...sectors, sectorCount: 0 } } as never)).sectors).toBeUndefined();
    expect(project(schema, makeFrame(schema, [50], { sectors: { ...sectors, currentSector: 9 } } as never)).sectors?.current).toBe(0);
  });

  it("lays out up to eight sectors and distinguishes waiting from unsupported", () => {
    const schema = makeSchema(["motion.speed"], "acc");
    const eight = { sectorCount: 8, currentSector: 7, currentTimes: [], lastTimes: [], bestTimes: [] };
    const projected = project(schema, makeFrame(schema, [50], { sectors: eight } as never));
    expect(projected.sectorsDataStatus).toBe("available");
    expect(projected.sectors?.count).toBe(8);
    const nine = project(schema, makeFrame(schema, [50], { sectors: { ...eight, sectorCount: 9 } } as never));
    expect(nine.sectors).toBeUndefined();
    expect(nine.sectorsDataStatus).toBe("unsupported");
    expect(project(schema, makeFrame(schema, [50])).sectorsDataStatus).toBe("waiting");
  });

  it("keeps the inner, middle and outer surface temperature of each tire, even as the only tire channels", () => {
    const ids = ["tire.temperature.surface.inner", "tire.temperature.surface.middle", "tire.temperature.surface.outer"];
    const schema = makeSchema(ids, "ac-evo", Object.fromEntries(ids.map((id) => [id, "°C"])));
    const projected = project(schema, makeFrame(schema, [[80, 81, 82, 83], [90, 91, 92, 93], [100, 101, 102, 103]]));
    expect(projected.tiresDataStatus).toBe("available");
    expect(projected.tires?.wheels.fl.surfaceProfileC).toEqual({ inner: 80, middle: 90, outer: 100 });
    expect(projected.tires?.wheels.rr.surfaceProfileC).toEqual({ inner: 83, middle: 93, outer: 103 });
  });

  it("converts tyre pressure from its declared unit and keeps each temperature band separate", () => {
    const ids = ["tires.tire-pressure", "tire.temperature.surface.representative", "tire.temperature.core", "tire.temperature.carcass.left", "tire.temperature.carcass.middle", "tire.temperature.carcass.right"];
    const schema = makeSchema(ids, "acc", { "tires.tire-pressure": "kPa", "tire.temperature.surface.representative": "°C", "tire.temperature.core": "°C", "tire.temperature.carcass.left": "°C", "tire.temperature.carcass.middle": "°C", "tire.temperature.carcass.right": "°C" });
    const values = [[172.4, 172.4, 200, 200], [80, 81, 82, 83], [90, 91, 92, 93], [70, 71, 72, 73], [71, 72, 73, 74], [72, 73, 74, 75]];
    const metric = project(schema, makeFrame(schema, values));
    expect(metric.tiresDataStatus).toBe("available");
    expect(metric.tires?.wheels.fl).toMatchObject({ tempC: 80, coreTempC: 90, carcassBandsC: [70, 71, 72], pressure: { value: 172.4, unit: "kPa" } });
    expect(metric.tires?.wheels.fl.carcassTempC).toBeUndefined();
    const imperial = project(schema, makeFrame(schema, values), 0, "imperial");
    expect(imperial.tires?.wheels.fl.pressure?.unit).toBe("psi");
    expect(imperial.tires?.wheels.fl.pressure?.value).toBeCloseTo(25.0, 1);
    const unknownUnit = makeSchema(["tires.tire-pressure"], "acc", { "tires.tire-pressure": "mystery" });
    const unknown = project(unknownUnit, makeFrame(unknownUnit, [[1, 1, 1, 1]]));
    expect(unknown.tires).toBeUndefined();
    expect(unknown.tiresDataStatus).toBe("waiting");
    const none = makeSchema(["motion.speed"], "acc");
    expect(project(none, makeFrame(none, [1])).tiresDataStatus).toBe("unsupported");
    expect(convertPressure(2, "bar", "kPa")).toBe(200);
    expect(convertPressure(100, "kPa", "psi")).toBeCloseTo(14.504, 3);
    expect(convertPressure(30, "psi", "psi")).toBe(30);
    expect(convertPressure(1, undefined, "kPa")).toBeUndefined();
  });

  it("projects fuel capacity only when its channel declares litres and marks missing fuel unsupported", () => {
    const acc = makeSchema(["fuel.fuel", "fuel.fuel-capacity"], "acc", { "fuel.fuel-capacity": "L" });
    expect(project(acc, makeFrame(acc, [30, 60])).fuel).toMatchObject({ amount: 30, unit: "L", capacityL: 60, fillRatio: 0.5 });
    const f1 = makeSchema(["fuel.fuel", "fuel.fuel-capacity"], "f1-2025", { "fuel.fuel-capacity": "L" });
    expect(project(f1, makeFrame(f1, [0.5, 110])).fuel).toMatchObject({ amount: 50, unit: "%", capacityL: 110 });
    const undeclared = makeSchema(["fuel.fuel", "fuel.fuel-capacity"], "acc");
    expect(project(undeclared, makeFrame(undeclared, [30, 60])).fuel?.capacityL).toBeUndefined();
    const none = makeSchema(["motion.speed"], "acc");
    expect(project(none, makeFrame(none, [1])).fuelDataStatus).toBe("unsupported");
  });

  it("projects fuel with pit estimates and g-force from native acceleration", () => {
    const schema = makeSchema(["fuel.fuel", "fuel.fuel-capacity", "motion.acceleration-x", "motion.acceleration-z"], "acc");
    const pit = { fuelPerLap: 2.5, fuelLapsRemaining: 12, pitInLaps: 11.5, limitedBy: "fuel" };
    const data = project(schema, makeFrame(schema, [30, 60, -19.62, 9.81], { pit } as never));
    expect(data.fuel).toMatchObject({ perLap: 2.5, lapsRemaining: 12, pitInLaps: 11.5, limitedBy: "fuel" });
    expect(data.fuel?.amount).toBeCloseTo(30);
    expect(data.gLat).toBeCloseTo(2);
    expect(data.gLon).toBeCloseTo(-1);
    expect(project(makeSchema(["motion.speed"], "acc"), makeFrame(makeSchema(["motion.speed"], "acc"), [10])).fuel).toBeUndefined();
  });

  it("projects electronics from mapped AC Evo channels and withholds the group when none is mapped", () => {
    const ids = ["electronics.traction-control-level", "electronics.tc-cut-level", "electronics.abs-level", "electronics.tc-intervention", "electronics.abs-intervention", "aero.drs-active", "fuel.battery-charge-fraction"];
    const schema = makeSchema(ids, "ac-evo");
    const data = project(schema, makeFrame(schema, [4, 2, 3, 1, 0, false, 0.72]));
    expect(data.electronics).toMatchObject({ tcLevel: 4, tcCut: 2, absLevel: 3, tcActive: true, absActive: false, drsActive: false });
    expect(data.electronics?.batteryPct).toBeCloseTo(72);
    const empty = makeSchema(["motion.speed"], "ac-evo");
    expect(project(empty, makeFrame(empty, [10])).electronics).toBeUndefined();
  });

  it("projects LMU hybrid battery and withholds it for cars without a motor", () => {
    const schema = makeSchema(["fuel.battery-charge-fraction", "fuel.virtual-energy", "diagnostics.regen-kw", "hybrid.motor.state"], "lmu");
    expect(project(schema, makeFrame(schema, [0.25, 0.5, 120, "3"])).hybrid).toEqual({ batteryPct: 25, virtualEnergyPct: 50, regenKw: 120 });
    expect(project(schema, makeFrame(schema, [0, 0.5, 0, "1"])).hybrid).toEqual({ batteryPct: 0, virtualEnergyPct: 50, regenKw: 0 });
    expect(project(schema, makeFrame(schema, [0, 0.5, 0, "0"])).hybrid).toEqual({ batteryPct: undefined, virtualEnergyPct: 50, regenKw: undefined });
    expect(project(schema, makeFrame(schema, [undefined, undefined, undefined, undefined])).hybrid).toBeUndefined();
  });

  it("projects F1 ERS charge and hides charge percentage for the 2026 wire format", () => {
    const schema = makeSchema(["fuel.ers-store-energy", "fuel.ers-deploy-mode", "identity.telemetry-wire-format"], "f1-2025");
    expect(project(schema, makeFrame(schema, [2_000_000, 2, 2025])).ers).toMatchObject({ format2026: false, storePct: 50, mode: "hotlap" });
    expect(project(schema, makeFrame(schema, [2_000_000, 2, 2026])).ers).toMatchObject({ format2026: true, storePct: undefined, storeJ: 2_000_000 });
    const acc = makeSchema(["fuel.ers-store-energy"], "acc");
    expect(project(acc, makeFrame(acc, [2_000_000])).ers).toBeUndefined();
  });
});
