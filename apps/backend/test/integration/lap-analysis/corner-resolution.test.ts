import { afterEach, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { trackCorners } from "@raceiq/db/schema";
import { saveCorners } from "@raceiq/backend-core/db/track-queries";
import type { Corner } from "@raceiq/backend-core/lap-analysis/corners";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { resolveLapCorners } from "../../../src/tracks/corner-resolution";
import { packet } from "../../support/corner-packet";

const trackId = "corner-resolution-regression";
const gameId = "fm-2023" as const;

afterEach(async () => {
  await db.delete(trackCorners).where(and(eq(trackCorners.trackId, trackId), eq(trackCorners.gameId, gameId))).run();
});

function turnTelemetry(): TelemetryPacket[] {
  return Array.from({ length: 120 }, (_, index) => ({
    gameId,
    DistanceTraveled: 3520 + index * 2,
    VelocityX: index < 60 ? 60 : index < 100 ? 20 : 20 + index - 100,
    VelocityY: 0,
    VelocityZ: 0,
    Steer: index >= 60 && index < 100 ? 60 : 0,
  }) as TelemetryPacket);
}

describe("resolveLapCorners database precedence", () => {
  const storedCorner: Corner = {
    index: 1,
    label: "T1",
    distanceStart: 100,
    distanceEnd: 200,
  };

  test("manual stored corners retain authority over lap detection", async () => {
    await saveCorners(trackId, [storedCorner], gameId, false);
    expect(await resolveLapCorners(trackId, gameId, turnTelemetry(), { segments: [] })).toEqual([storedCorner]);
  });

  test("auto-detected stored rows do not shadow the selected lap's detection", async () => {
    await saveCorners(trackId, [{ ...storedCorner, distanceStart: 5000, distanceEnd: 5100 }], gameId, true);
    const [corner] = await resolveLapCorners(trackId, gameId, turnTelemetry(), { segments: [] });
    expect(corner).toMatchObject({ index: 1, label: "T1", minSpeedKph: 72 });
    expect(corner.distanceStart).toBeGreaterThan(0);
    expect(corner.distanceStart).toBeLessThan(200);
    expect(corner.distanceEnd).toBeGreaterThan(corner.distanceStart);
    expect(corner.distanceEnd).toBeLessThanOrEqual(238);
  });

  test("official segment definitions win over stored rows", async () => {
    await saveCorners(trackId, [storedCorner], gameId, false);
    const segments: NamedSegment[] = [
      { type: "corner", name: "Official T1", number: 1, startFrac: 0.2, endFrac: 0.3 },
    ];
    expect(await resolveLapCorners(trackId, gameId, [packet(1000), packet(2000)], { segments })).toEqual([
      { index: 0, label: "T1", distanceStart: 200, distanceEnd: 300 },
    ]);
  });
});
