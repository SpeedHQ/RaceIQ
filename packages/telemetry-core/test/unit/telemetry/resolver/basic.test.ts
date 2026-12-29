import { describe, expect, test } from "bun:test";
import { KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { getTelemetryVariable } from "@raceiq/shared/telemetry/catalog/query";
import { TELEMETRY_DERIVATION_VERSION } from "@raceiq/telemetry-core/telemetry/derivations/builtins";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import { TELEMETRY_PARSER_VERSIONS, TELEMETRY_RESOLVER_VERSION } from "@raceiq/shared/telemetry/resolver/versions";
import { packet } from "../../../support/resolver";

describe("compiled telemetry resolver", () => {
  test("compiles normalized packet fields for every supported simulator", () => {
    for (const gameId of KNOWN_GAME_IDS) {
      const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
        simulator: gameId,
        requested: [{ semanticId: "motion.speed", required: true }],
      });
      const speed = resolver.slot("motion.speed");
      const frame = resolver.createFrameView(packet(gameId), { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) });

      expect(frame.readNumber(speed)).toBe(42);
      expect(frame.resolveNumber(speed)).toMatchObject({
        semanticId: "motion.speed",
        value: 42,
        mappingStatus: getTelemetryVariable("motion.speed").games[gameId].kind,
        state: "ok",
        provenance: {
          simulator: gameId,
          parserVersion: TELEMETRY_PARSER_VERSIONS[gameId],
          resolverVersion: TELEMETRY_RESOLVER_VERSION,
        },
      });
      expect(resolver.derivationVersion).toBe(TELEMETRY_DERIVATION_VERSION);
    }
  });

  test("replay samples preserve freshness boundaries and invalid values across reused frames", () => {
    const resolver = compileTelemetryResolver({ simulator: "lmu", requested: [{ semanticId: "motion.speed" }] });
    const slot = resolver.slot("motion.speed");
    let view = resolver.createFrameView(
      packet("lmu", { Speed: 42 }),
      { timestamp: { domain: "session", milliseconds: 2_000 }, updateSequence: 1n },
      undefined,
      () => ({ domain: "session", milliseconds: 1_000 }),
    );
    expect(view.resolveSample(slot)).toEqual({
      semanticId: "motion.speed", value: 42, unit: "m/s", state: "ok", freshness: "fresh",
    });
    view = resolver.createFrameView(
      packet("lmu", { Speed: 42 }),
      { timestamp: { domain: "session", milliseconds: 2_001 }, updateSequence: 2n },
      view,
      () => ({ domain: "session", milliseconds: 1_000 }),
    );
    expect(view.resolveSample(slot)).toEqual({
      semanticId: "motion.speed", value: 42, unit: "m/s", state: "stale", freshness: "stale",
    });
    view = resolver.createFrameView(
      packet("lmu", { Speed: NaN }),
      { timestamp: { domain: "session", milliseconds: 2_002 }, updateSequence: 3n },
      view,
    );
    expect(view.resolveSample(slot)).toMatchObject({ value: null, state: "invalid" });
    expect(view.readNumber(slot)).toBeUndefined();
  });

  test("uses normalized packet values without running a derivation DAG", () => {
    let evaluations = 0;
    const derivation = {
      id: "test.override-normalized-speed",
      version: "1",
      output: {
        semanticId: "motion.speed",
        unit: "m/s",
        valueType: "number" as const,
      },
      inputs: [],
      missingDataPolicy: "unavailable" as const,
      deterministic: true,
      codeHash: "sha256:test-override-normalized-speed",
      evaluate: () => {
        evaluations += 1;
        return { state: "ok" as const, value: 999 };
      },
    };
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "acc",
      requested: [{ semanticId: "motion.speed" }],
      derivations: [derivation],
    });
    const resolved = resolver
      .createFrameView(packet("acc", { Speed: 42 }), { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) })
      .resolveNumber(resolver.slot("motion.speed"));

    expect(resolved).toMatchObject({
      value: 42,
      mappingStatus: "normalized",
      confidence: 0.99,
      confidenceComponents: {
        semanticFidelity: 0.99,
        freshness: 1,
        inputCompleteness: 1,
      },
    });
    expect(resolved.provenance.derivation).toBeUndefined();
    expect(evaluations).toBe(0);
  });

  test("executes normalized fuel-percentage conversions", () => {
    for (const simulator of ["fm-2023", "f1-2025"] as const) {
      const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
        simulator,
        requested: [{ semanticId: "fuel.fuel-percent" }],
      });
      const slot = resolver.slot("fuel.fuel-percent");
      const frame = resolver.createFrameView(packet(simulator, { Fuel: 0.375 }), { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) });

      expect(frame.readNumber(slot)).toBe(37.5);
      expect(frame.resolveNumber(slot)).toMatchObject({
        value: 37.5,
        mappingStatus: "normalized",
        state: "ok",
      });
    }
  });

  test("keeps litre-based fuel percentages missing without usable capacity", () => {
    for (const simulator of ["acc", "ac-evo", "lmu"] as const) {
      const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
        simulator,
        requested: [{ semanticId: "fuel.fuel-percent" }],
      });
      const slot = resolver.slot("fuel.fuel-percent");
      for (const Fuel of [0, 0.5, 1]) {
        for (const FuelCapacity of [NaN, 0]) {
          const frame = resolver.createFrameView(
            packet(simulator, { Fuel, FuelCapacity }),
            { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: 1n },
          );
          expect(frame.resolveNumber(slot)).toMatchObject({ value: null, state: Number.isNaN(FuelCapacity) ? "invalid" : "missing" });
        }
      }
      const frame = resolver.createFrameView(
        packet(simulator, { Fuel: 0.5, FuelCapacity: 100 }),
        { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: 1n },
      );
      expect(frame.resolveNumber(slot)).toMatchObject({ value: 0.5, state: "ok" });
    }
  });

  test("normalizes Forza representative tire temperatures to Celsius", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "fm-2023",
      requested: [{ semanticId: "tire.temperature.surface.representative", required: true }],
    });
    const slot = resolver.slot("tire.temperature.surface.representative");
    const first = resolver.createFrameView(
      packet("fm-2023", { TireTempFL: 212, TireTempFR: 32, TireTempRL: 68, TireTempRR: 86 }),
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) },
    );
    expect(first.resolveValue<readonly number[]>(slot)).toMatchObject({
      value: [100, 0, 20, 30],
      unit: "°C",
      mappingStatus: "normalized",
      provenance: { sourceChannel: "TelemetryPacket.TireTempFL" },
    });
    const second = resolver.createFrameView(
      packet("fm-2023", { TireTempFL: 50, TireTempFR: 59, TireTempRL: 77, TireTempRR: 95 }),
      { timestamp: { domain: "session", milliseconds: 1_001 }, updateSequence: BigInt(1_001) },
      first,
    );
    expect(second.resolveValue<readonly number[]>(slot).value).toEqual([10, 15, 25, 35]);
  });


  test("reuses one frame view without retaining per-frame values", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "acc",
      requested: [{ semanticId: "motion.speed" }],
    });
    const speed = resolver.slot("motion.speed");
    const first = resolver.createFrameView(packet("acc", { Speed: 10 }), { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) });
    expect(first.readNumber(speed)).toBe(10);

    const second = resolver.createFrameView(packet("acc", { Speed: 20, TimestampMS: 2_000 }), { timestamp: { domain: "session", milliseconds: 2_000 }, updateSequence: BigInt(2_000) }, first);
    expect(second).toBe(first);
    expect(second.readNumber(speed)).toBe(20);
  });

  test("tracks pit snapshots from their own source change", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "iracing",
      requested: [{ semanticId: "tires.tire-wear" }],
      staleAfterMs: { "tires.tire-wear": 50 },
    });
    const slot = resolver.slot("tires.tire-wear");
    const snapshot = {
      TireWearFL: 0.80,
      TireWearFR: 0.81,
      TireWearRL: 0.82,
      TireWearRR: 0.83,
    };
    const first = resolver.createFrameView(packet("iracing", snapshot), {
      timestamp: { domain: "session", milliseconds: 1_000 },
      updateSequence: 1n,
    });
    expect(first.resolveValue(slot)).toMatchObject({
      freshness: "fresh",
      provenance: {
        sourceObservation: {
          timestamp: { domain: "session", milliseconds: 1_000 },
          updateSequence: 1n,
        },
      },
    });

    const second = resolver.createFrameView(
      packet("iracing", snapshot),
      {
        timestamp: { domain: "session", milliseconds: 1_100 },
        updateSequence: 2n,
      },
      first,
    );

    expect(second.readValue(slot)).toBeUndefined();
    expect(second.resolveValue(slot)).toMatchObject({
      value: [0.80, 0.81, 0.82, 0.83],
      state: "stale",
      freshness: "stale",
      confidenceComponents: { freshness: 0 },
      provenance: {
        sourceObservation: {
          timestamp: { domain: "session", milliseconds: 1_000 },
          updateSequence: 1n,
        },
      },
    });
  });

  test("reports cross-domain freshness as unknown until source changes", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "iracing",
      requested: [{ semanticId: "tires.tire-wear" }],
      staleAfterMs: { "tires.tire-wear": 50 },
    });
    const slot = resolver.slot("tires.tire-wear");
    const snapshot = {
      TireWearFL: 0.80,
      TireWearFR: 0.81,
      TireWearRL: 0.82,
      TireWearRR: 0.83,
    };
    const first = resolver.createFrameView(packet("iracing", snapshot), {
      timestamp: { domain: "session", milliseconds: 1_000 },
      updateSequence: 1n,
    });
    expect(first.readValue<readonly number[]>(slot)).toEqual([0.80, 0.81, 0.82, 0.83]);

    const unknown = resolver.createFrameView(
      packet("iracing", snapshot),
      {
        timestamp: { domain: "wall-clock", milliseconds: 1_800_000_000_000 },
        updateSequence: 2n,
      },
      first,
    );
    expect(unknown.readValue<readonly number[]>(slot)).toEqual([0.80, 0.81, 0.82, 0.83]);
    expect(unknown.resolveValue(slot)).toMatchObject({
      state: "ok",
      freshness: "unknown",
      confidence: null,
      confidenceComponents: { freshness: null },
      provenance: {
        sourceObservation: {
          timestamp: { domain: "session", milliseconds: 1_000 },
          updateSequence: 1n,
        },
      },
    });

    const changed = resolver.createFrameView(
      packet("iracing", { ...snapshot, TireWearFL: 0.84 }),
      {
        timestamp: { domain: "wall-clock", milliseconds: 1_800_000_000_001 },
        updateSequence: 3n,
      },
      unknown,
    );
    expect(changed.resolveValue(slot)).toMatchObject({
      freshness: "fresh",
      confidenceComponents: { freshness: 1 },
      provenance: {
        sourceObservation: {
          timestamp: {
            domain: "wall-clock",
            milliseconds: 1_800_000_000_001,
          },
          updateSequence: 3n,
        },
      },
    });
  });

  test("converts matching monotonic timestamps from nanoseconds for freshness", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "iracing",
      requested: [{ semanticId: "tires.tire-wear" }],
      staleAfterMs: { "tires.tire-wear": 50 },
    });
    const slot = resolver.slot("tires.tire-wear");
    const snapshot = {
      TireWearFL: 0.80,
      TireWearFR: 0.81,
      TireWearRL: 0.82,
      TireWearRR: 0.83,
    };
    const first = resolver.createFrameView(packet("iracing", snapshot), {
      timestamp: { domain: "monotonic", nanoseconds: 1_000_000_000n },
      updateSequence: 1n,
    });
    expect(first.readValue<readonly number[]>(slot)).toEqual([0.80, 0.81, 0.82, 0.83]);

    const stale = resolver.createFrameView(
      packet("iracing", snapshot),
      {
        timestamp: { domain: "monotonic", nanoseconds: 1_060_000_000n },
        updateSequence: 2n,
      },
      first,
    );
    expect(stale.resolveValue(slot)).toMatchObject({
      state: "stale",
      freshness: "stale",
      confidenceComponents: { freshness: 0 },
    });
  });

  test("exposes unavailable mappings through stable slots", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "f1-2025",
      requested: [{ semanticId: "weather.wind-speed" }],
    });
    const slot = resolver.slot("weather.wind-speed");
    const frame = resolver.createFrameView(packet("f1-2025"), { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1_000) });

    expect(frame.readNumber(slot)).toBeUndefined();
    expect(frame.resolveNumber(slot)).toMatchObject({
      value: null,
      mappingStatus: "unavailable",
      state: "missing",
    });
  });

  test("shares a resolved value within one frame and never across frames", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, { simulator: "acc", requested: [{ semanticId: "motion.speed" }] });
    const slot = resolver.slot("motion.speed");
    const observation = (updateSequence: bigint) => ({ timestamp: { domain: "session" as const, milliseconds: 1_000 }, updateSequence });
    const view = resolver.createFrameView(packet("acc", { Speed: 42 }), observation(1n));
    const first = view.resolveValue(slot);
    expect(view.resolveMany([slot, slot])).toEqual([first, first]);
    expect(view.resolveMany([slot])[0]).toBe(first);
    expect(view.resolveBoolean(slot).value).toBe(true);
    const sample = view.resolveSample(slot);
    expect(Object.keys(sample).sort()).toEqual(["freshness", "semanticId", "state", "unit", "value"]);
    sample.value = 0;
    expect(view.resolveValue(slot)).toBe(first);
    expect(view.resolveSample(slot).value).toBe(42);

    const next = resolver.createFrameView(packet("acc", { Speed: 43 }), observation(2n), view);
    expect(next.resolveValue(slot)).toMatchObject({ value: 43 });
    expect(first.value).toBe(42);
  });
});

test("a value resolved as another type is converted or reported invalid", () => {
  const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
    simulator: "acc",
    requested: [{ semanticId: "motion.speed" }, { semanticId: "race.pit-status" }],
  });
  const view = resolver.createFrameView(packet("acc", { acc: { pitStatus: "out" } as never }), {
    timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: 1n,
  });
  const speed = resolver.slot("motion.speed");
  const pitStatus = resolver.slot("race.pit-status");
  expect(view.resolveNumber(speed)).toMatchObject({ value: 42, state: "ok" });
  expect(view.resolveBoolean(speed)).toMatchObject({ value: true, state: "ok" });
  expect(view.resolveValue(pitStatus)).toMatchObject({ value: "out", state: "ok" });
  expect(view.resolveNumber(pitStatus)).toMatchObject({ value: null, state: "invalid", confidence: 0, confidenceComponents: { inputCompleteness: 0 } });
  expect(view.resolveBoolean(pitStatus)).toMatchObject({ value: null, state: "invalid", confidence: 0 });
});
