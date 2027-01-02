import { Effect } from "effect";
import { listEvents, recordEvents, updateEventPayload } from "@raceiq/event-pipeline";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { ScreenStandings } from "@raceiq/shared/telemetry/live/screen-standings";
import { isScreenCarId } from "../gap-lap-history";
import { shownAt } from "./board-drivers";

/** During an overtake the board and the track can disagree for a moment about who is next to the player. */
const NAME_HELD_MS = 3_000;
/** The board and the measured gap may disagree for a few frames without starting over. */
const MAX_LAPSE_MS = 1_000;
const SOURCE = "standings";

interface DriverName { carId: string; name: string }

export interface DriverNameStore {
  save(sessionId: number, driver: DriverName): Promise<void>;
  load(sessionId: number): Promise<DriverName[]>;
}

const sessionDriverNames: DriverNameStore = {
  async save(sessionId, driver) {
    await recordEvents([{ source: SOURCE, type: "driver-name", sessionId, lap: null, dedupeKey: driver.carId, payload: driver }]);
    await updateEventPayload(sessionId, SOURCE, driver.carId, driver);
  },
  load: async (sessionId) => (await listEvents({ sessionId, source: SOURCE })).map(({ payload }) => payload as DriverName),
};

/** Who drives which car. The board names only the cars near the player, and telemetry names none. */
export class BoardDriverNames {
  private readonly names = new Map<string, string>();
  private readonly candidates = new Map<string, { name: string; sinceMs: number; seenMs: number; readId: number }>();
  private sessionId: number | null = null;
  private stored: Promise<unknown> = Promise.resolve();

  private readonly store: DriverNameStore;

  constructor(store: DriverNameStore = sessionDriverNames) {
    this.store = store;
  }

  /** Starts a session, with the names that it already has after RaceIQ restarts. */
  start(sessionId: number): Promise<void> {
    this.names.clear();
    this.candidates.clear();
    this.sessionId = sessionId;
    return this.run("read", () => this.store.load(sessionId).then((drivers) => {
      if (this.sessionId !== sessionId) return;
      for (const { carId, name } of drivers) if (!this.names.has(carId)) this.names.set(carId, name);
    }));
  }

  observe(standings: ScreenStandings | null | undefined, trend: LiveGapTrendData | null, timeMs: number, readId: number): void {
    if (!standings || !trend) return;
    for (const side of ["ahead", "behind"] as const) {
      const near = trend[side];
      const name = near?.carId && !isScreenCarId(near.carId) ? shownAt(standings, side, near.gapS)?.name : null;
      if (name) this.see(near!.carId!, name, timeMs, readId);
    }
  }

  nameOf(carId: string): string | undefined {
    return this.names.get(carId);
  }

  /** Resolves when every name seen so far is stored. */
  async settled(): Promise<void> {
    await this.stored;
  }

  private see(carId: string, name: string, timeMs: number, readId: number): void {
    const candidate = this.candidates.get(carId);
    if (candidate?.name !== name || timeMs < candidate.seenMs || timeMs - candidate.seenMs > MAX_LAPSE_MS) {
      this.candidates.set(carId, { name, sinceMs: timeMs, seenMs: timeMs, readId });
      return;
    }
    candidate.seenMs = timeMs;
    if (readId === candidate.readId || timeMs - candidate.sinceMs < NAME_HELD_MS || this.names.get(carId) === name) return;
    this.names.set(carId, name);
    const { sessionId } = this;
    if (sessionId === null) return;
    const previous = this.stored;
    this.stored = this.run("stored", () => previous.then(() => this.store.save(sessionId, { carId, name })));
  }

  private run(action: string, work: () => Promise<void>): Promise<void> {
    return Effect.runPromise(Effect.tryPromise(work).pipe(
      Effect.catch((error) => Effect.sync(() => console.warn(`[Standings] Driver names could not be ${action}:`, error))),
    ));
  }
}
