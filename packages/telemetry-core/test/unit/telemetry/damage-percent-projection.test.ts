import { describe, expect, test } from "bun:test";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import { packet } from "../../support/resolver";

function resolve(gameId: GameId, values: Partial<TelemetryPacket>, ids: string[]) {
  const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, { simulator: gameId, requested: ids.map((semanticId) => ({ semanticId })) });
  const frame = resolver.createFrameView(packet(gameId, values), { timestamp: { domain: "session", milliseconds: 1_000 }, updateSequence: BigInt(1) });
  return Object.fromEntries(ids.map((id) => [id, frame.resolveValue(resolver.slot(id)).value]));
}

describe("damage percent projection", () => {
  test("AC Evo suspension damage fraction becomes per-wheel percent", () => {
    const out = resolve("ac-evo", { acc: { suspensionDamage: [0, 0.25, 0.5, 1] } as TelemetryPacket["acc"] }, ["damage.suspension-damage"]);
    expect(out["damage.suspension-damage"]).toEqual([0, 25, 50, 100]);
  });

  test("AMS2 damage fractions become percent", () => {
    const out = resolve("ams2", { ams2: { aeroDamage: 0.4, engineDamage: 0.1, suspensionDamage: [0, 0.3, 0, 0], brakeDamage: [0, 0, 0.5, 0] } as TelemetryPacket["ams2"] },
      ["damage.aero-damage", "damage.engine-damage", "damage.suspension-damage", "damage.brakes-damage"]);
    expect(out["damage.aero-damage"]).toBe(40);
    expect(out["damage.engine-damage"]).toBe(10);
    expect(out["damage.suspension-damage"]).toEqual([0, 30, 0, 0]);
    expect(out["damage.brakes-damage"]).toEqual([0, 0, 50, 0]);
  });
});
