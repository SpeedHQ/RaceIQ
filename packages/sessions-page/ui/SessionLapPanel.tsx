import type { GameId } from "@raceiq/shared/games/ids";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { ReactNode } from "react";
import { RaceResultLedger } from "./RaceResultLedger";
import { SessionLapTable } from "./SessionLapTable";
import { SessionOpponentRecords } from "./SessionOpponentRecords";
import type { SessionLapTableProps } from "./types";

export type LapTableControls = Omit<SessionLapTableProps, "session" | "laps"> & { refreshProcessingStatus: () => void };

/** The timeline of each recording of one run, shown above its laps. */
export function SessionTimelines({ sessions, laps, gameId }: Pick<SessionLapPanelProps, "sessions" | "laps" | "gameId">) {
  return gameId && sessions.map((session) => (
    <RaceResultLedger key={session.id} sessionId={session.id} gameId={gameId} enabled laps={laps.filter((lap) => lap.sessionId === session.id)} />
  ));
}

type SessionLapPanelProps = {
  /** The recordings of one run; opponents belong to a recording, laps are listed together. */
  sessions: SessionMeta[];
  bestLapTime?: number;
  laps: SessionLapTableProps["laps"];
  gameId: GameId | null;
  controls: LapTableControls;
  /** Shown right under the laps, ahead of opponents. */
  children?: ReactNode;
};

export function SessionLapPanel({ sessions, bestLapTime, laps, gameId, controls, children }: SessionLapPanelProps) {
  const lapsOf = (session: SessionMeta) => laps.filter((lap) => lap.sessionId === session.id);
  return (
    <div className="min-w-0">
      {laps.length > 0 && <SessionLapTable session={{ ...sessions[0]!, bestLapTime }} laps={laps} {...controls} />}
      {children}
      {gameId === "lmu" && sessions.map((session) => <SessionOpponentRecords key={session.id} session={session} laps={lapsOf(session)} enabled />)}
    </div>
  );
}
