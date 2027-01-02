import { Effect } from "effect";
import { listEvents, recordEvents } from "@raceiq/event-pipeline";
import { ENGINEER_QUERY_TIMEOUT_MS } from "@raceiq/shared/racing/live/engineer-questions";

const RECORD_TYPES = ["driver-asked", "engineer-answered", "radio-said"] as const;
type EngineerRecordType = (typeof RECORD_TYPES)[number];

const SPEAKERS: Record<EngineerRecordType, string> = {
  "driver-asked": "Driver asked",
  "engineer-answered": "You answered",
  "radio-said": "You said on the radio",
};
/** Keeps a long race within a small prompt; the oldest lines are left out first. */
const RECORD_MAX_CHARS = 12_000;

/** Everything asked and said in one session, kept with the session in the database. */
export interface EngineerRecord {
  add(type: EngineerRecordType, text: string): void;
  /** One line per entry, oldest first. */
  read(): Promise<string[]>;
}

const isRecordType = (type: string): type is EngineerRecordType => (RECORD_TYPES as readonly string[]).includes(type);

export function createEngineerRecord(liveSession: () => { sessionId: number } | null, currentLap: () => Promise<number | null>): EngineerRecord {
  let written: Promise<unknown> = Promise.resolve();
  const warn = (error: unknown) => Effect.sync(() => console.warn("[RaceEngineer] The session record failed:", error));
  const readLap = (): Promise<number | null> => Effect.runPromise(Effect.tryPromise(currentLap).pipe(
    Effect.timeout(ENGINEER_QUERY_TIMEOUT_MS),
    Effect.catch((error) => warn(error).pipe(Effect.as(null))),
  ));

  return {
    add(type, text) {
      const session = liveSession();
      if (!session) return;
      const event = { source: "race-engineer" as const, type, sessionId: session.sessionId, dedupeKey: crypto.randomUUID(), payload: { text }, createdAt: new Date().toISOString() };
      const ready = Promise.all([readLap(), written]);
      written = Effect.runPromise(Effect.tryPromise(() => ready.then(([lap]) => recordEvents([{ ...event, lap }]))).pipe(Effect.catch(warn)));
    },
    async read() {
      const session = liveSession();
      if (!session) return [];
      await written;
      const events = await Effect.runPromise(Effect.tryPromise(() => listEvents({ sessionId: session.sessionId, source: "race-engineer" })).pipe(
        Effect.catch((error) => warn(error).pipe(Effect.as([]))),
      ));
      return newest(events.flatMap(({ type, lap, createdAt, payload }) => {
        if (!isRecordType(type)) return [];
        const minutes = Math.max(0, Math.round((Date.now() - Date.parse(createdAt)) / 60_000));
        return `${lap === null ? "" : `Lap ${lap}, `}${minutes} min ago. ${SPEAKERS[type]}: ${(payload as { text: string }).text}`;
      }));
    },
  };
}

function newest(lines: readonly string[]): string[] {
  let chars = 0;
  const first = lines.findLastIndex((line) => (chars += line.length + 1) > RECORD_MAX_CHARS);
  return lines.slice(first + 1);
}
