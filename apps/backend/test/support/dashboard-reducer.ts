import { type GameId } from "@raceiq/shared/games/ids";
import {
  type DashboardRequest,
} from "@raceiq/shared/racing/sessions/dashboard";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";

export const request: DashboardRequest = {
  from: "2026-01-01T00:00:00.000Z",
  to: "2027-01-01T00:00:00.000Z",
};

export const baseSession = (overrides: Partial<SessionMeta> = {}): SessionMeta => ({
  id: 1, gameId: "acc" as GameId, carId: "7", trackId: "8",
  ownership: "mine", createdAt: "2026-06-01T12:00:00.000Z", sessionType: "race",
  processing: { state: "ready", stage: null, error: null },
  ...overrides,
});

export const sprintShootoutVariants = ["sprint-shootout-1", "short-sprint-shootout", "one-shot-sprint-shootout"];
