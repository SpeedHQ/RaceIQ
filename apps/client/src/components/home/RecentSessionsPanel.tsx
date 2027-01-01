import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import type { DashboardRecentSession, DashboardSessionLap } from "@raceiq/shared/racing/sessions/dashboard";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { Skeleton } from "@raceiq/client-ui/skeleton";
import { useTrackOutline } from "@raceiq/client-platform/hooks/track-queries";
import { m } from "@raceiq/client-platform/messages";
import { formatBestLap, formatDay, formatLaps, formatTimeOfDay, inSentence, NO_VALUE, sessionResultLabel } from "./dashboard-format";
import { trackPath, trackShape } from "./dashboard-track";
import { GAME_MARKS } from "@raceiq/client-platform/media/game-marks";
import { gameBrand } from "./game-brands";
import { Panel, PanelTitle } from "./panels";
import type { HomeDashboardProps } from "./types";
import "./recent-sessions.css";

type RecentSessionsProps = Pick<HomeDashboardProps, "response" | "state" | "trackName" | "carName" | "canOpenSession" | "onOpenSession">;

/** Laps this much slower than the best share the shortest bar. */
const SLOWEST_SHOWN = 1.15;
const RECENT_ROWS = 5;

/** The newest sessions; clicking anywhere on a row opens it. */
export function RecentSessionsPanel({ title, showGame = false, response, state, trackName, carName, canOpenSession, onOpenSession }: { title: string; showGame?: boolean } & RecentSessionsProps) {
  const sessions = response?.recentSessions.slice(0, RECENT_ROWS) ?? [];
  return <Panel span={8}>
    <PanelTitle>{title}</PanelTitle>
    <div aria-busy={state === "loading"}>
      {state === "loading" && Array.from({ length: RECENT_ROWS }, (_, row) => <Skeleton key={row} className="recent-loading" />)}
      {sessions.map((session) => <RecentSessionRow
        key={`${session.id}:${session.run?.lapId ?? ""}`}
        session={session}
        track={session.run?.routeName ?? session.track.name ?? (session.track.id ? trackName(session.gameId, session.track.id) : m.home_insights_unknown_track())}
        car={session.car.name ?? (session.car.id ? carName(session.gameId, session.car.id) : NO_VALUE)}
        showGame={showGame}
        disabled={!canOpenSession(session)}
        onOpen={() => onOpenSession(session)}
      />)}
    </div>
    {response && sessions.length === 0 && <p className="dash-note">{m.home_no_sessions()}</p>}
  </Panel>;
}

function RecentSessionRow({ session, track, car, showGame, disabled, onOpen }: { session: DashboardRecentSession; track: string; car: string; showGame: boolean; disabled: boolean; onOpen: () => void }) {
  const { data: outline } = useTrackOutline(session.track.id ?? undefined, session.gameId, session.run?.routeId);
  const shape = trackShape(outline, 1.3);
  const brand = gameBrand(session.gameId);
  const type = sessionResultLabel(session.sessionType, session.finishingPosition);
  const summary = [car, type === NO_VALUE ? null : inSentence(type), formatLaps(session.lapCount)].filter((part) => part && part !== NO_VALUE);
  return <button type="button" className="recent-row" disabled={disabled} onClick={onOpen}>
    {shape
      ? <svg viewBox={`-20 -20 ${shape.width + 40} ${shape.height + 40}`} aria-hidden="true"><path className="dash-track" d={trackPath(shape.points, shape.closed)} stroke="var(--dash-track-small)" strokeWidth={1.75} /></svg>
      : <span />}
    <span>
      <b title={track}>{track}</b>
      <span className="recent-summary">{showGame && <img data-game-brand={session.gameId} src={GAME_MARKS[session.gameId]} alt={brand.name} />}<span title={summary.join(", ")}>{summary.join(", ")}</span></span>
    </span>
    <time className="recent-when" dateTime={parseUtcTimestamp(session.createdAt).toISOString()}><span>{formatTimeOfDay(session.createdAt)}</span> <span className="dash-muted">{formatDay(session.createdAt)}</span></time>
    <LapStrip laps={session.laps} bestLapSeconds={session.bestLapSeconds} />
    <span className="recent-lap"><DotNumber value={formatBestLap(session.bestLapSeconds)} />{session.isPersonalBest && <small>{m.home_dash_new_pb()}</small>}</span>
  </button>;
}

function LapStrip({ laps, bestLapSeconds }: { laps: DashboardSessionLap[]; bestLapSeconds: number | null }) {
  // The two times reach the page by different routes and can differ in their last digits.
  const best = bestLapSeconds === null ? -1 : laps.findIndex((lap) => lap.isValid && Math.abs(lap.seconds - bestLapSeconds) < 0.0005);
  const fastest = bestLapSeconds ?? Math.min(...laps.map((lap) => lap.seconds));
  return <span className="recent-strip" style={{ gap: laps.length <= 40 ? 2 : laps.length <= 90 ? 1 : 0 }} aria-hidden="true">
    {laps.map(({ seconds, isValid }, index) => {
      const pace = Math.min(1, Math.max(0, (SLOWEST_SHOWN - seconds / fastest) / (SLOWEST_SHOWN - 1)));
      const height = index === best ? 100 : isValid ? 38 + pace * 50 : 30;
      return <i key={index} data-highlight={index === best || undefined} data-invalid={!isValid || undefined} style={{ height: `${height}%` }} />;
    })}
  </span>;
}
