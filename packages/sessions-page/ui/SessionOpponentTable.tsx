import type { OpponentLapCatalog } from "@raceiq/lap-replay-contracts";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";
import { lapGap } from "./helpers";
import { useSessionsPageHost } from "./host";
import { fastestSectors, OPPONENT_SECTORS, opponentClasses, opponentLapTiming, opponentStandings, type OpponentLap, type OpponentStanding, type Standing } from "./opponents";
import { Segmented } from "./Segmented";
import { useCountLabels } from "./useCountLabels";

const ALL_CLASSES = "";

type Columns = { classes: boolean; timing: boolean };
type LapActions = { replay: (lap: OpponentLap) => void; compare: (lap: OpponentLap) => void };

type SessionOpponentTableProps = {
  session: SessionMeta;
  laps: readonly LapMeta[];
  /** The player lap that replays and comparisons start from. */
  playerLapId: number;
  catalog: OpponentLapCatalog;
  expandedOpponents: ReadonlySet<string>;
  toggleOpponent: (id: string) => void;
  /** Stores the open drivers and scroll position so Back from a replay restores them. */
  rememberPosition: () => void;
};

export function SessionOpponentTable({ session, laps, playerLapId, catalog, expandedOpponents, toggleOpponent, rememberPosition }: SessionOpponentTableProps) {
  const { m, Table, TableHeader, TableHead, TableRow } = useSessionsPageHost();
  const navigate = useNavigate();
  const [className, setClassName] = useState(ALL_CLASSES);
  const classes = useMemo(() => opponentClasses(catalog), [catalog]);
  const standings = useMemo(() => opponentStandings(catalog, session, laps, className || null), [catalog, session, laps, className]);
  const bestSectors = useMemo(() => fastestSectors(standings), [standings]);
  const columns: Columns = { classes: classes.length > 1 && !className, timing: standings.some(({ opponent, time }) => opponent && time !== null) };
  const leaderTime = standings[0]?.time ?? null;
  const actions: LapActions = {
    replay: (lap) => {
      rememberPosition();
      void navigate({ to: `/lmu/sessions/${session.id}/replay/${playerLapId}` as never, search: { opponentLap: lap.opponentLapId, opponentRevision: catalog.sourceRevision } as never, resetScroll: false });
    },
    compare: (lap) => {
      void navigate({ to: "/lmu/compare" as never, search: { track: session.trackId ?? "", carA: session.carId ?? "", lapA: playerLapId, reference: "opponent", opponentLap: lap.opponentLapId, opponentRevision: catalog.sourceRevision } as never });
    },
  };
  return (
    <>
      <OpponentHeading count={standings.filter(({ opponent }) => opponent).length}>
        {classes.length > 1 && <Segmented label={m.track_detail_class()} value={className} onChange={setClassName} options={[[ALL_CLASSES, m.sessions_activity_all()], ...classes.map((name) => [name, name] as const)]} />}
      </OpponentHeading>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead />
            <TableHead>{m.label_driver()}</TableHead>
            {columns.classes && <TableHead className="ses-l">{m.track_detail_class()}</TableHead>}
            {columns.timing && <>
              <TableHead>{m.sessions_col_best_lap()}</TableHead>
              <TableHead>{m.sessions_col_gap()}</TableHead>
              {OPPONENT_SECTORS.map((sector) => <TableHead key={sector}>S{sector}</TableHead>)}
            </>}
            <TableHead />
          </TableRow>
        </TableHeader>
        {standings.map((standing, index) => (
          <StandingRows
            key={standing.opponent?.opponentSessionId ?? "player"}
            standing={standing}
            rank={standing.time === null ? null : index + 1}
            leaderTime={leaderTime}
            bestSectors={bestSectors}
            columns={columns}
            expanded={standing.opponent !== null && expandedOpponents.has(standing.opponent.opponentSessionId)}
            toggleOpponent={toggleOpponent}
            detailsId={`opponent-laps-${session.id}-${standing.opponent?.opponentSessionId}`}
            actions={actions}
          />
        ))}
      </Table>
    </>
  );
}

export function OpponentHeading({ count, children }: { count?: number; children?: ReactNode }) {
  const { m } = useSessionsPageHost();
  return <div className="ses-opp-head"><h3>{m.compare_reference_opponents()}{count !== undefined && <small>{count}</small>}</h3>{children}</div>;
}

type StandingRowsProps = {
  standing: Standing;
  rank: number | null;
  leaderTime: number | null;
  bestSectors: readonly (number | null)[];
  columns: Columns;
  expanded: boolean;
  toggleOpponent: (id: string) => void;
  detailsId: string;
  actions: LapActions;
};

function StandingRows({ standing, rank, leaderTime, bestSectors, columns, expanded, toggleOpponent, detailsId, actions }: StandingRowsProps) {
  const { m, TableBody, TableRow, TableCell } = useSessionsPageHost();
  const { opponent, time, sectors } = standing;
  const timing = columns.timing && <TimingCells time={time} sectors={sectors} referenceTime={leaderTime} bestSectors={bestSectors} />;
  if (!opponent) {
    return (
      <TableBody data-opponent-player="">
        <TableRow>
          <TableCell className="ses-dim">{rank}</TableCell>
          <TableCell><strong>{m.lap_pace_you()}</strong></TableCell>
          {columns.classes && <TableCell />}
          {timing}
          <TableCell />
        </TableRow>
      </TableBody>
    );
  }
  return (
    <TableBody id={detailsId} data-testid="opponent-session" data-opponent-session-id={opponent.opponentSessionId} data-open={expanded ? "" : undefined}>
      <TableRow>
        <TableCell className="ses-dim">{rank}</TableCell>
        <TableCell title={`#${opponent.vehicleId}/${opponent.incarnation}`}>
          <strong>{opponent.driverName ?? m.common_unknown()}</strong>
          {opponent.carName && <small>{opponent.carName}</small>}
        </TableCell>
        {columns.classes && <TableCell className="ses-l ses-dim">{opponent.className}</TableCell>}
        {timing}
        <TableCell><LapsButton standing={standing} expanded={expanded} detailsId={detailsId} toggleOpponent={toggleOpponent} /></TableCell>
      </TableRow>
      {expanded && standing.laps.map((lap) => <OpponentLapRow key={lap.opponentLapId} lap={lap} driverName={opponent.driverName} bestTime={time} columns={columns} actions={actions} />)}
    </TableBody>
  );
}

function LapsButton({ standing: { opponent, laps }, expanded, detailsId, toggleOpponent }: { standing: OpponentStanding; expanded: boolean; detailsId: string; toggleOpponent: (id: string) => void }) {
  const { m, Button } = useSessionsPageHost();
  const counts = useCountLabels();
  return (
    <Button
      type="button"
      className="ses-btn"
      disabled={laps.length === 0}
      aria-expanded={expanded}
      aria-controls={detailsId}
      onClick={(event) => {
        event.stopPropagation();
        toggleOpponent(opponent.opponentSessionId);
      }}
    >
      {expanded ? m.sessions_hide_laps() : counts.laps(laps.length)}<span className="sr-only"> {opponent.driverName}</span>
    </Button>
  );
}

function TimingCells({ time, sectors, referenceTime, bestSectors }: { time: number | null; sectors: readonly (number | null)[]; referenceTime: number | null; bestSectors?: readonly (number | null)[] }) {
  const { m, TableCell, formatLapTime } = useSessionsPageHost();
  const isBest = time !== null && time === referenceTime;
  const gap = isBest ? m.label_best() : lapGap(time ?? 0, referenceTime ?? 0);
  return (
    <>
      <TableCell data-opponent-time="" className={isBest && bestSectors ? "ses-t ses-best" : "ses-t"}>{time === null ? "–" : formatLapTime(time)}</TableCell>
      <TableCell data-opponent-gap="" className="ses-dim">{gap}</TableCell>
      {sectors.map((value, index) => (
        <TableCell key={OPPONENT_SECTORS[index]} data-opponent-sector={OPPONENT_SECTORS[index]} className={value !== null && value === bestSectors?.[index] ? "ses-best" : ""}>
          {value === null ? "–" : value < 60 ? value.toFixed(3) : formatLapTime(value)}
        </TableCell>
      ))}
    </>
  );
}

type Messages = ReturnType<typeof useSessionsPageHost>["m"];

function lapCaveat(m: Messages, lap: OpponentLap): string | null {
  if (lap.validity === "invalid") return m.sessions_opponents_invalid();
  return lap.coverage === "partial" ? m.compare_opponent_coverage_partial() : null;
}

function lapDetails(m: Messages, lap: OpponentLap): string {
  return [
    lap.validity === "unknown" ? m.sessions_opponents_unknown() : null,
    lap.reasons.includes("restricted-channels") ? m.compare_opponent_restricted_channels() : null,
  ].filter((text) => text !== null).join(", ");
}

function OpponentLapRow({ lap, driverName, bestTime, columns, actions }: { lap: OpponentLap; driverName: string | null; bestTime: number | null; columns: Columns; actions: LapActions }) {
  const { m, TableRow, TableCell } = useSessionsPageHost();
  const { time, sectors } = opponentLapTiming(lap);
  const caveat = lapCaveat(m, lap);
  return (
    <TableRow data-testid="opponent-lap" data-opponent-lap-id={lap.opponentLapId} data-invalid={lap.validity === "invalid" ? "" : undefined}>
      <TableCell />
      <TableCell title={lapDetails(m, lap) || undefined}>
        {m.label_lap()} {lap.lapNumber ?? "–"}
        {caveat && <small>{caveat}</small>}
      </TableCell>
      {columns.classes && <TableCell />}
      {columns.timing && <TimingCells time={time} sectors={sectors} referenceTime={bestTime} />}
      <TableCell><OpponentLapActions lap={lap} driverName={driverName} actions={actions} /></TableCell>
    </TableRow>
  );
}

function OpponentLapActions({ lap, driverName, actions }: { lap: OpponentLap; driverName: string | null; actions: LapActions }) {
  const { m } = useSessionsPageHost();
  const target = `${driverName ?? ""} ${lap.lapNumber ?? ""}`;
  const comparable = lap.mode !== "unavailable" && lap.comparableSemanticIds.length > 0;
  const replayable = lap.mode === "telemetry";
  return (
    <div className="ses-lap-act">
      {comparable && <LapActionButton label={m.sessions_opponents_compare()} target={target} onSelect={() => actions.compare(lap)} />}
      {replayable && <LapActionButton label={m.sessions_replay_lap()} target={target} onSelect={() => actions.replay(lap)} />}
      {!comparable && !replayable && <span className="ses-dim">{m.sessions_opponents_no_comparable()}</span>}
    </div>
  );
}

function LapActionButton({ label, target, onSelect }: { label: string; target: string; onSelect: () => void }) {
  const { Button } = useSessionsPageHost();
  return <Button type="button" className="ses-btn" aria-label={`${label} ${target}`} onClick={(event) => { event.stopPropagation(); onSelect(); }}>{label}</Button>;
}
