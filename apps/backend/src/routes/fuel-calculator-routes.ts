import { Hono } from "hono";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import type { FuelCalculatorBaseline } from "@raceiq/shared/racing/fuel-calculator";
import { getRecordedFuelBaseline, NO_LIVE_FUEL_BASELINE } from "@raceiq/backend-core/db/fuel-calculator-queries";
import { lapDetector } from "@raceiq/backend-core/telemetry/live-pipeline";

export interface LiveCarTrack {
  gameId: GameId;
  carId: string;
  trackId: string;
}

function ordinal(id: string): number | null {
  const value = Number(id);
  return id.trim() !== "" && Number.isInteger(value) ? value : null;
}

export function createFuelCalculatorRoutes(getLiveSession: () => LiveCarTrack | null = () => lapDetector.session) {
  return new Hono().get("/api/fuel-calculator", async (c) => {
    const parsed = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!parsed.success) return c.json({ error: "Missing or invalid X-Game-Id" }, 400);
    const session = getLiveSession();
    if (!session || session.gameId !== parsed.data) return c.json<FuelCalculatorBaseline>(NO_LIVE_FUEL_BASELINE);
    const { recorded, unit } = await getRecordedFuelBaseline(session.gameId, session.carId, session.trackId);
    return c.json<FuelCalculatorBaseline>({
      live: true,
      carOrdinal: ordinal(session.carId),
      trackOrdinal: ordinal(session.trackId),
      recorded,
      unit: recorded ? unit : null,
    });
  });
}

export const fuelCalculatorRoutes = createFuelCalculatorRoutes();
