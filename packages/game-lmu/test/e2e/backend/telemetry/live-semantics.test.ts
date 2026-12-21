import { expect, test } from "bun:test";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import { packet } from "@raceiq/telemetry-core/test-support/telemetry/resolver";
import { liveSemanticIds } from "@raceiq/telemetry-core/telemetry/live/semantics";
  test("resolves LMU session type for live frames", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "lmu",
      requested: [{ semanticId: "session.session-type" }],
    });
    const frame = resolver.createFrameView(
      packet("lmu", { lmu: { sessionType: "race" } as never }),
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1) },
    );
    expect(frame.resolveValue(resolver.slot("session.session-type")).value).toBe("race");
  });

  test("resolves LMU string identity through the live allowlist", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "lmu",
      requested: liveSemanticIds("lmu").map((semanticId) => ({ semanticId })),
    });
    const frame = resolver.createFrameView(
      packet("lmu", { carId: "Custom / Car", trackId: "spa_2023/spawec", lmu: { carId: "Custom / Car", trackId: "spa_2023/spawec" } as never }),
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1) },
    );
    expect(frame.resolveValue(resolver.slot("identity.car-id")).value).toBe("Custom / Car");
    expect(frame.resolveValue(resolver.slot("identity.track-id")).value).toBe("spa_2023/spawec");
  });

  test("resolves LMU opponent arrays for positions, speed, class position and yaw", () => {
    const ids = [
      "motion.competitor.position-x", "motion.competitor.position-z", "motion.competitor.speed",
      "race.competitor.class-position", "motion.competitor.yaw",
    ];
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "lmu",
      requested: ids.map((semanticId) => ({ semanticId })),
    });
    const frame = resolver.createFrameView(
      packet("lmu", {
        lmu: {
          competitorCarIndex: [54, 16],
          competitorPositionX: [10, 20],
          competitorPositionZ: [30, 40],
          competitorSpeed: [20, 0],
          competitorClassPosition: [1, 2],
          competitorYaw: [0.5, -0.5],
        } as never,
      }),
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1) },
    );
    for (const [semanticId, expected] of [
      ["motion.competitor.position-x", [10, 20]],
      ["motion.competitor.position-z", [30, 40]],
      ["motion.competitor.speed", [20, 0]],
      ["race.competitor.class-position", [1, 2]],
      ["motion.competitor.yaw", [0.5, -0.5]],
    ] as const) {
      expect(frame.resolveValue(resolver.slot(semanticId)).value).toEqual(expected);
    }
  });

  test("LMU scoring snapshots resolve derived competitor arrays when packet arrays are absent", () => {
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "lmu",
      requested: [
        { semanticId: "motion.competitor.speed" },
        { semanticId: "race.competitor.class-position" },
        { semanticId: "motion.competitor.yaw" },
      ],
    });
    const channel = (value: number) => ({ state: "ok", value });
    const frame = resolver.createFrameView(
      packet("lmu", {
        lmuContext: {
          competitors: [
            { vehicleId: 54, channels: { "motion.competitor.speed": channel(20), "race.competitor.class-position": channel(1), "motion.competitor.yaw": channel(0.5) } },
            { vehicleId: 16, channels: { "motion.competitor.speed": channel(0), "race.competitor.class-position": channel(2), "motion.competitor.yaw": channel(-0.5) } },
          ],
        } as never,
      }),
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1) },
    );
    expect(frame.resolveValue(resolver.slot("motion.competitor.speed")).value).toEqual([20, 0]);
    expect(frame.resolveValue(resolver.slot("race.competitor.class-position")).value).toEqual([1, 2]);
    expect(frame.resolveValue(resolver.slot("motion.competitor.yaw")).value).toEqual([0.5, -0.5]);
  });

  test("resolves LMU dent severity as an arbitrary-length live array", () => {
    expect(liveSemanticIds("lmu")).toContain("damage.dent-severity");
    const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, {
      simulator: "lmu",
      requested: [{ semanticId: "damage.dent-severity" }],
    });
    const frame = resolver.createFrameView(
      packet("lmu", { lmu: { dentSeverity: [0, 1, 2, 0, 1, 0, 0, 2] } as never }),
      { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1) },
    );
    expect(frame.resolveValue(resolver.slot("damage.dent-severity")).value).toEqual([0, 1, 2, 0, 1, 0, 0, 2]);
  });
