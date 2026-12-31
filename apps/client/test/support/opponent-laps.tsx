import type { OpponentLapCatalog, OpponentLapSummary } from "@raceiq/lap-replay-contracts";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { screen, type renderWithQueries } from "@raceiq/test-dom";

type User = ReturnType<typeof renderWithQueries>["user"];

export function opponentLap(id: string, extra: Partial<OpponentLapSummary> = {}): OpponentLapSummary {
  return {
    opponentLapId: id, sessionKey: "race", vehicleId: 2, incarnation: 1, driverName: "Controlled opponent", carName: "Ferrari 499P", className: "HYPERCAR",
    lapNumber: 1, coverage: "complete", validity: "unknown", lapTime: { state: "ok", value: 12 } as OpponentLapSummary["lapTime"], sectors: [],
    comparableSemanticIds: ["motion.speed"], mode: "telemetry", reasons: [], ...extra,
  };
}

export const unavailableLap = (id: string, extra: Partial<OpponentLapSummary> = {}) =>
  opponentLap(id, { mode: "unavailable", lapTime: { state: "missing", value: null } as OpponentLapSummary["lapTime"], comparableSemanticIds: [], reasons: ["no-comparable-data"], ...extra });

export const catalogOf = (extra: Partial<OpponentLapCatalog> = {}): OpponentLapCatalog =>
  ({ playerLapId: 7, sourceRevision: "r1", opponentRetention: "retained", opponentAvailability: "complete", indexState: "ready", sessions: [], laps: [], ...extra });

export const playerLap = (extra: Partial<LapMeta> = {}): LapMeta =>
  ({ id: 7, sessionId: 3, gameId: "lmu", trackId: "bahrain", carId: "499p", lapNumber: 1, lapTime: 12, isValid: true, createdAt: "2026-12-01T12:00:00Z", processing: { state: "ready", stage: null, error: null }, ...extra }) as LapMeta;

export const select = (name: "Sessions" | "Driver" | "Recorded opponent lap") => screen.getByRole<HTMLInputElement>("combobox", { name });
export const compareButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Compare this lap" });

/** Opens a select and returns the text of its options. */
export async function optionsOf(user: User, name: Parameters<typeof select>[0]): Promise<string[]> {
  await user.click(select(name));
  const options = (await screen.findAllByRole("option")).map((option) => option.textContent!);
  await user.keyboard("{Escape}");
  return options;
}

export async function choose(user: User, name: Parameters<typeof select>[0], option: string): Promise<void> {
  await user.click(select(name));
  await user.click(await screen.findByRole("option", { name: option }));
}
