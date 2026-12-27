import { describe, expect, test } from "bun:test";
import { KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { lmuSourceTimestamp } from "@raceiq/shared/telemetry/lmu-source-time";
import { packet } from "../../../support/resolver";

describe("compiled telemetry resolver native sources", () => {
  test("resolves RaceIQ frame acquisition time for every game and leaves historical frames missing", () => {
    for (const simulator of KNOWN_GAME_IDS) {
      const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
        simulator,
        requested: [{ semanticId: "timing.frame-time-ms", required: true }],
      });
      const slot = resolver.slot("timing.frame-time-ms");
      const context = { timestamp: { domain: "wall-clock" as const, milliseconds: 1_700_000_000_000 }, updateSequence: 1n };
      const current = resolver.createFrameView(packet(simulator, {
        extendedRaceIQ: { frameTimeMs: 1_700_000_000_123 },
      }), context);
      expect(current.readNumber(slot)).toBe(1_700_000_000_123);
      const historical = resolver.createFrameView(packet(simulator), context);
      expect(historical.resolveNumber(slot)).toMatchObject({ state: "missing", value: null });
    }
  });

  test("resolves recorded iRacing Celsius, torque and native fractional humidity without changing units", () => {
    const ids = ["engine.coolant-temperature", "engine.oil-temperature", "inputs.steering-wheel-torque", "weather.relative-humidity"];
    const resolver = compileTelemetryResolver<{ packet: TelemetryPacket; nativeValues: Record<string, unknown> }>(TELEMETRY_CATALOG, { simulator: "iracing", requested: ids.map(semanticId => ({ semanticId })) });
    const nativeValues = { WaterTemp: 78.45, OilTemp: 77.45, SteeringWheelTorque: -0.728, RelativeHumidity: 0.69134 };
    const view = resolver.createFrameView({ packet: packet("iracing"), nativeValues }, { timestamp: { domain: "session", milliseconds: 1000 }, updateSequence: 1n });
    expect(view.readNumber(resolver.slot(ids[0]))).toBe(78.45);
    expect(view.readNumber(resolver.slot(ids[1]))).toBe(77.45);
    expect(view.readNumber(resolver.slot(ids[2]))).toBe(-0.728);
    expect(view.readNumber(resolver.slot(ids[3]))).toBeCloseTo(69.134);
  });

  test("keeps native humidity endpoints and Celsius zero, but rejects invalid or absent source values", () => {
    const resolver = compileTelemetryResolver<{ packet: TelemetryPacket; nativeValues: Record<string, unknown> }>(TELEMETRY_CATALOG, { simulator: "iracing", requested: [{ semanticId: "weather.relative-humidity" }, { semanticId: "engine.coolant-temperature" }] });
    const humidity = resolver.slot("weather.relative-humidity");
    const coolant = resolver.slot("engine.coolant-temperature");
    for (const fraction of [0, 1, -0.1, 1.1, NaN, Infinity, undefined]) {
      const view = resolver.createFrameView({ packet: packet("iracing"), nativeValues: { RelativeHumidity: fraction, WaterTemp: 0 } }, { timestamp: { domain: "session", milliseconds: 1000 }, updateSequence: 1n });
      expect(view.readNumber(coolant)).toBe(0);
      if (fraction === 0 || fraction === 1) expect(view.readNumber(humidity)).toBe(fraction * 100);
      else expect(view.resolveNumber(humidity)).toMatchObject({ state: "missing", value: null });
    }
  });

  test("resolves F1 competitor world positions as metres and keeps a car without a position as a hole in place", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "f1-2025",
      requested: [{ semanticId: "motion.competitor.position-x" }, { semanticId: "motion.competitor.position-z" }],
    });
    const complete = resolver.createFrameView(
      packet("f1-2025", { f1: { grid: [{ posX: 101.5, posZ: -40 }, { posX: -7, posZ: 0 }] } } as never),
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: 1n },
    );
    expect(complete.resolveValue(resolver.slot("motion.competitor.position-x"))).toMatchObject({ state: "ok", value: [101.5, -7] });
    expect(complete.resolveValue(resolver.slot("motion.competitor.position-z"))).toMatchObject({ state: "ok", value: [-40, 0] });
    const frame = resolver.createFrameView(
      packet("f1-2025", { f1: { grid: [{ posX: 101.5, posZ: -40 }, { posZ: 12 }, { posX: -7, posZ: 0 }] } } as never),
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: 1n },
    );
    const x = frame.resolveValue<readonly unknown[]>(resolver.slot("motion.competitor.position-x"));
    const z = frame.resolveValue<readonly unknown[]>(resolver.slot("motion.competitor.position-z"));
    expect(x).toMatchObject({ state: "ok", value: [101.5, null, -7] });
    expect(z).toMatchObject({ state: "ok", value: [-40, 12, 0] });
  });

  test("resolves competitor height for every game with a native Y", () => {
    const cases = [
      ["f1-2025", { f1: { grid: [{ posY: 4.5 }, {}] } }, [4.5, null]],
      ["ac-evo", { acc: { acEvo: { carPositionY: [4.5, -1] } } }, [4.5, -1]],
      ["lmu", { lmu: { competitorPositionY: [4.5, null] } }, [4.5, null]],
    ] as const;
    for (const [simulator, extension, expected] of cases) {
      const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, { simulator, requested: [{ semanticId: "motion.competitor.position-y" }] });
      const frame = resolver.createFrameView(packet(simulator, extension as never), { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: 1n });
      expect(frame.resolveValue(resolver.slot("motion.competitor.position-y"))).toMatchObject({ state: "ok", value: [...expected] });
    }
  });

  test("resolves the AMS2 parser's finish status code", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, { simulator: "ams2", requested: [{ semanticId: "race.finish-status" }] });
    const frame = resolver.createFrameView(packet("ams2", { ams2: { finishStatus: 1 } } as never), { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: 1n });
    expect(frame.resolveValue(resolver.slot("race.finish-status"))).toMatchObject({ state: "ok", value: "1" });
  });

  test("reads per-wheel values in declared catalog order", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "fm-2023",
      requested: [{ semanticId: "tires.tire-slip-ratio" }],
    });
    const slot = resolver.slot("tires.tire-slip-ratio");
    const frame = resolver.createFrameView(
      packet("fm-2023", {
        TireSlipRatioFL: 0.1,
        TireSlipRatioFR: 0.2,
        TireSlipRatioRL: 0.3,
        TireSlipRatioRR: 0.4,
      }),
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) },
    );

    expect(frame.readValue<readonly number[]>(slot)).toEqual([0.1, 0.2, 0.3, 0.4]);
    expect(frame.resolveValue<readonly number[]>(slot)).toMatchObject({
      value: [0.1, 0.2, 0.3, 0.4],
      state: "ok",
    });
  });
  test("aliases canonical wheel order to iRacing LF/RF/LR keys", () => {
    const resolver = compileTelemetryResolver<{
      packet: TelemetryPacket;
      nativeValues: Record<string, unknown>;
    }>(TELEMETRY_CATALOG, {
      simulator: "iracing",
      requested: [{ semanticId: "brakes.brake-line-press" }],
    });
    const slot = resolver.slot("brakes.brake-line-press");
    const frame = resolver.createFrameView(
      {
        packet: packet("iracing"),
        nativeValues: {
          LFbrakeLinePress: 11,
          RFbrakeLinePress: 12,
          LRbrakeLinePress: 13,
          RRbrakeLinePress: 14,
        },
      },
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) },
    );

    expect(frame.readValue<readonly number[]>(slot)).toEqual([11, 12, 13, 14]);
  });
  test("falls back from absent packet fields to native sources", () => {
    const resolver = compileTelemetryResolver<{
      packet: TelemetryPacket;
      nativeValues: Record<string, unknown>;
    }>(TELEMETRY_CATALOG, {
      simulator: "fm-2023",
      requested: [{ semanticId: "motion.speed" }],
    });
    const slot = resolver.slot("motion.speed");
    const frame = resolver.createFrameView(
      {
        packet: packet("fm-2023", {
          Speed: undefined as unknown as number,
        }),
        nativeValues: { Speed: 61 },
      },
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) },
    );

    expect(frame.readNumber(slot)).toBe(61);
  });
  test("does not return raw native units when normalized packet data is absent", () => {
    const resolver = compileTelemetryResolver<{
      packet: TelemetryPacket;
      nativeValues: Record<string, unknown>;
    }>(TELEMETRY_CATALOG, {
      simulator: "acc",
      requested: [{ semanticId: "motion.speed" }],
    });
    const slot = resolver.slot("motion.speed");
    const frame = resolver.createFrameView(
      {
        packet: packet("acc", {
          Speed: undefined as unknown as number,
        }),
        nativeValues: { "Physics.speedKmh": 219.6 },
      },
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) },
    );

    expect(frame.readNumber(slot)).toBeUndefined();
    expect(frame.resolveNumber(slot)).toMatchObject({
      value: null,
      mappingStatus: "normalized",
      state: "missing",
    });
  });
  test("assembles and reuses ordered native per-wheel storage", () => {
    type NativeFrame = {
      packet: TelemetryPacket;
      nativeValues: Record<string, unknown>;
    };
    const resolver = compileTelemetryResolver<NativeFrame>(TELEMETRY_CATALOG, {
      simulator: "fm-2023",
      requested: [{ semanticId: "tires.tire-slip-ratio" }],
    });
    const slot = resolver.slot("tires.tire-slip-ratio");
    const nativeValues = {
      TireSlipRatioFL: 0.1,
      TireSlipRatioFR: 0.2,
      TireSlipRatioRL: 0.3,
      TireSlipRatioRR: 0.4,
    };
    const nativeFrame: NativeFrame = {
      packet: packet("fm-2023", {
        TireSlipRatioFL: undefined as unknown as number,
        TireSlipRatioFR: undefined as unknown as number,
        TireSlipRatioRL: undefined as unknown as number,
        TireSlipRatioRR: undefined as unknown as number,
      }),
      nativeValues,
    };
    const firstFrame = resolver.createFrameView(nativeFrame, { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) });
    const first = firstFrame.readValue<number[]>(slot)!;
    expect(first).toEqual([0.1, 0.2, 0.3, 0.4]);

    nativeValues.TireSlipRatioFL = 1.1;
    nativeValues.TireSlipRatioFR = 1.2;
    nativeValues.TireSlipRatioRL = 1.3;
    nativeValues.TireSlipRatioRR = 1.4;
    const secondFrame = resolver.createFrameView(nativeFrame, { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) }, firstFrame);
    const second = secondFrame.readValue<number[]>(slot)!;
    expect(second).toBe(first);
    expect(second).toEqual([1.1, 1.2, 1.3, 1.4]);
  });

  test("reads collection source paths in packet order", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "f1-2025",
      requested: [
        { semanticId: "race.competitor.driver-name" },
        { semanticId: "race.competitor.position" },
        { semanticId: "timing.competitor.gap-to-leader" },
        { semanticId: "timing.sector.competitor-last.s1" },
      ],
    });
    const frame = resolver.createFrameView(
      packet("f1-2025", {
        f1: {
          grid: [
            { name: "Alpha", position: 1, gapToLeader: 0, lastS1: 31.2 },
            { name: "Bravo", position: 2, gapToLeader: 1.5, lastS1: 32.4 },
          ],
        },
      } as never),
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) },
    );

    expect(frame.readValue<readonly string[]>(resolver.slot("race.competitor.driver-name"))).toEqual(["Alpha", "Bravo"]);
    expect(frame.readValue<readonly number[]>(resolver.slot("race.competitor.position"))).toEqual([1, 2]);
    expect(frame.readValue<readonly number[]>(resolver.slot("timing.competitor.gap-to-leader"))).toEqual([0, 1.5]);
    expect(frame.readValue<readonly number[]>(resolver.slot("timing.sector.competitor-last.s1"))).toEqual([31.2, 32.4]);
  });
  test("resolves canonical F1 weather, sector, and aero damage facts", () => {
    const requested = [
      "weather.weather-type",
      "timing.sector.current-index",
      "damage.front-left-wing-damage",
      "damage.front-right-wing-damage",
      "damage.rear-wing-damage",
      "damage.floor-damage",
      "damage.diffuser-damage",
      "damage.sidepod-damage",
    ] as const;
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "f1-2025",
      requested: requested.map((semanticId) => ({ semanticId })),
    });
    const frame = resolver.createFrameView(
      packet("f1-2025", {
        f1: {
          weatherType: "3",
          currentSector: 2,
          frontLeftWingDamage: 11,
          frontRightWingDamage: 12,
          rearWingDamage: 13,
          floorDamage: 14,
          diffuserDamage: 15,
          sidepodDamage: 16,
        },
      } as never),
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: 1n },
    );

    expect(frame.resolveValue(resolver.slot("weather.weather-type"))).toMatchObject({ state: "ok", value: "3" });
    expect(frame.resolveValue(resolver.slot("timing.sector.current-index"))).toMatchObject({ state: "ok", value: 2 });
    expect(requested.slice(2).map((semanticId) => frame.readValue(resolver.slot(semanticId)))).toEqual([11, 12, 13, 14, 15, 16]);
  });
  test("resolves canonical ACC and iRacing Live Engineer extensions", () => {
    const accResolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "acc",
      requested: [
        { semanticId: "identity.player-car-index" },
        { semanticId: "identity.player-car-class-id" },
        { semanticId: "session.session-type" },
        { semanticId: "race.competitor.connected" },
      ],
    });
    const accFrame = accResolver.createFrameView(packet("acc", { acc: { broadcastPlayerCarIndex: 4, broadcastPlayerCarClassId: "gt3", broadcastSessionType: "race", broadcastConnected: [true, false] } } as never), { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) });
    expect(accFrame.readValue<unknown>(accResolver.slot("identity.player-car-index"))).toBe(4);
    expect(accFrame.readValue<unknown>(accResolver.slot("identity.player-car-class-id"))).toBe("gt3");
    expect(accFrame.readValue<unknown>(accResolver.slot("session.session-type"))).toBe("race");
    expect(accFrame.readValue<unknown>(accResolver.slot("race.competitor.connected"))).toEqual([true, false]);

    const iracingResolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "iracing",
      requested: [
        { semanticId: "identity.player-car-class-id" },
        { semanticId: "session.session-type" },
        { semanticId: "race.competitor.pit-status" },
        { semanticId: "race.competitor.track-location" },
      ],
    });
    const iracingFrame = iracingResolver.createFrameView(packet("iracing", { iracing: { playerCarClassId: "1", sessionType: "practice", competitorPitStatus: ["out"], competitorTrackLocationName: ["track"] } } as never), { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) });
    expect(iracingFrame.readValue<unknown>(iracingResolver.slot("identity.player-car-class-id"))).toBe("1");
    expect(iracingFrame.readValue<unknown>(iracingResolver.slot("session.session-type"))).toBe("practice");
    expect(iracingFrame.readValue<unknown>(iracingResolver.slot("race.competitor.pit-status"))).toEqual(["out"]);
    expect(iracingFrame.readValue<unknown>(iracingResolver.slot("race.competitor.track-location"))).toEqual(["track"]);
  });
  test("iRacing canonical opponent mappings never fall back to unjoined native arrays", () => {
    const requested = [
      "race.competitor.car-index", "race.competitor.driver-id", "race.competitor.driver-name",
      "race.competitor.car-class-id", "race.competitor.car-class-name",
      "race.competitor.laps-complete", "race.competitor.pit-status", "race.competitor.track-location",
      "timing.competitor.last-lap-time",
    ];
    const resolver = compileTelemetryResolver<{ packet: TelemetryPacket; nativeValues: Record<string, unknown> }>(TELEMETRY_CATALOG, {
      simulator: "iracing", requested: requested.map((semanticId) => ({ semanticId })),
    });
    const frame = resolver.createFrameView({
      packet: packet("iracing"),
      nativeValues: {
        CarIdxLapCompleted: [1, 0, 0, 0, 0, 0, 0, 4],
        CarIdxLastLapTime: [90, 0, 0, 0, 0, 0, 0, 88],
        CarIdxOnPitRoad: [false, false], CarIdxTrackSurface: [3, 3], CarIdxClass: [1, 1],
        SessionInfo: { DriverInfo: { Drivers: [
          { CarIdx: 0, UserID: 11, UserName: "Player", CarClassID: 1, CarClassShortName: "GT3" },
          { CarIdx: 7, UserID: 22, UserName: "Opponent", CarClassID: 1, CarClassShortName: "GT3" },
        ] } },
      },
    }, { timestamp: { domain: "session", milliseconds: 1000 }, updateSequence: 1n });
    for (const semanticId of requested) expect(frame.resolveValue(resolver.slot(semanticId)).state).toBe("missing");
  });
  test("uses scoring time only for scoring-backed source channels and advances unchanged values on new scoring time", () => {
    type NativeFrame = { packet: TelemetryPacket };
    const resolver = compileTelemetryResolver<NativeFrame>(TELEMETRY_CATALOG, {
      simulator: "lmu",
      requested: [{ semanticId: "weather.rain-intensity" }, { semanticId: "engine.rpm" }],
    });
    const weatherSlot = resolver.slot("weather.rain-intensity");
    const engineSlot = resolver.slot("engine.rpm");
    const native: NativeFrame = {
      packet: packet("lmu", {
        lmu: { telemetryElapsedTime: 10, scoringElapsedTime: 10, rainIntensity: 0, engineRpm: 9_000 } as never,
      }),
    };
    const first = resolver.createFrameView(native, { timestamp: { domain: "session", milliseconds: 10_000 }, updateSequence: 5n }, undefined, lmuSourceTimestamp);
    const firstWeather = first.resolveNumber(weatherSlot).provenance.sourceObservation;
    expect(firstWeather).toEqual({ timestamp: { domain: "session", milliseconds: 10_000 }, updateSequence: 5n });

    native.packet = packet("lmu", {
      lmu: { telemetryElapsedTime: 10.5, scoringElapsedTime: 10, rainIntensity: 0, engineRpm: 9_000 } as never,
    });
    const frozenScoring = resolver.createFrameView(native, { timestamp: { domain: "session", milliseconds: 10_500 }, updateSequence: 6n }, first, lmuSourceTimestamp);
    expect(frozenScoring.resolveNumber(weatherSlot).provenance.sourceObservation).toBe(firstWeather);
    expect(frozenScoring.resolveNumber(engineSlot).provenance.sourceObservation).toEqual({ timestamp: { domain: "session", milliseconds: 10_500 }, updateSequence: 6n });
    expect(frozenScoring.resolveNumber(weatherSlot).value).toBe(0);

    native.packet = packet("lmu", {
      lmu: { telemetryElapsedTime: 11, scoringElapsedTime: 11, rainIntensity: 0, engineRpm: 9_000 } as never,
    });
    const advancedScoring = resolver.createFrameView(native, { timestamp: { domain: "session", milliseconds: 11_000 }, updateSequence: 7n }, frozenScoring, lmuSourceTimestamp);
    expect(advancedScoring.resolveNumber(weatherSlot).provenance.sourceObservation).toEqual({ timestamp: { domain: "session", milliseconds: 11_000 }, updateSequence: 7n });
  });
});
