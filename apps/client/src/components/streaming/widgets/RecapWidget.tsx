import type { SessionMeta, SessionRecap } from "@raceiq/shared/racing/sessions/types";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { useSessionRecap, useSessions } from "@/hooks/session-queries";
import type { OverlayConfig } from "@/lib/streaming-config";
import type { OverlayData } from "@/lib/streaming-data";
import { m } from "@/paraglide/messages";
import { useGameId } from "@/stores/game";
import { DASH, formatOverlayDelta, formatOverlayLapTime, OverlayLabel, OverlayNotice, OverlayPanel, OverlayStat } from "../overlay-ui";

const SESSION_POLL_MS = 15_000;

function latestFinishedSession(sessions: readonly SessionMeta[] | undefined, liveSessionId: number | null | undefined): SessionMeta | undefined {
  let latest: SessionMeta | undefined;
  for (const session of sessions ?? []) {
    if (session.id === liveSessionId || !session.lapCount) continue;
    if (!latest || session.createdAt > latest.createdAt || (session.createdAt === latest.createdAt && session.id > latest.id)) latest = session;
  }
  return latest;
}

function formatDuration(seconds: number): string {
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}` : `${minutes}:${String(secs).padStart(2, "0")}`;
}

const SECTOR_STATUS = {
  record: { color: "var(--lap-record)", label: m.recap_sector_record },
  "session-best": { color: "var(--delta-gain)", label: m.recap_sector_session_best },
  lost: { color: "var(--severity-caution)", label: m.recap_sector_lost },
} as const;

const CHART = { width: 1060, height: 420, left: 72, right: 16, top: 20, bottom: 40 };

function LapChart({ recap }: { recap: SessionRecap }) {
  const laps = recap.sparkline.filter((lap) => lap.lapTimeSec > 0);
  const valid = laps.filter((lap) => lap.isValid).map((lap) => lap.lapTimeSec);
  if (laps.length === 0 || valid.length === 0) return <OverlayNotice>{m.recap_no_laps()}</OverlayNotice>;
  const best = Math.min(...valid);
  // Outliers such as pit or formation laps would flatten every racing lap into one line.
  const ceiling = Math.min(Math.max(...valid), best * 1.08);
  const floor = best - (ceiling - best) * 0.15 - 0.2;
  const top = ceiling + (ceiling - best) * 0.1 + 0.2;
  const plotWidth = CHART.width - CHART.left - CHART.right;
  const plotHeight = CHART.height - CHART.top - CHART.bottom;
  const slot = plotWidth / laps.length;
  const barWidth = Math.max(4, Math.min(48, slot * 0.7));
  const y = (seconds: number) => CHART.top + plotHeight * (1 - (Math.max(floor, Math.min(seconds, top)) - floor) / (top - floor));
  const ticks = [best, (best + top) / 2, top];
  return (
    <svg viewBox={`0 0 ${CHART.width} ${CHART.height}`} className="h-full w-full" role="img" aria-label={m.recap_pace()}>
      {ticks.map((tick) => (
        <g key={tick}>
          <line x1={CHART.left} x2={CHART.width - CHART.right} y1={y(tick)} y2={y(tick)} stroke="var(--app-border)" strokeDasharray={tick === best ? undefined : "4 6"} />
          <text x={CHART.left - 10} y={y(tick) + 5} textAnchor="end" fontSize="15" fontFamily="var(--font-mono)" fill={tick === best ? "var(--lap-record)" : "var(--app-text-muted)"}>{formatOverlayLapTime(tick)}</text>
        </g>
      ))}
      {laps.map((lap, index) => {
        const x = CHART.left + slot * index + (slot - barWidth) / 2;
        const isBest = lap.isValid && lap.lapTimeSec === best;
        const barTop = y(lap.lapTimeSec);
        const fill = !lap.isValid ? "var(--app-text-dim)" : isBest ? "var(--lap-record)" : "var(--app-accent)";
        return (
          <g key={lap.lapId}>
            <rect x={x} y={barTop} width={barWidth} height={CHART.height - CHART.bottom - barTop} rx="3" fill={fill} opacity={lap.isValid ? 1 : 0.45} />
            {(laps.length <= 30 || index % Math.ceil(laps.length / 30) === 0) && (
              <text x={x + barWidth / 2} y={CHART.height - CHART.bottom + 24} textAnchor="middle" fontSize="14" fontFamily="var(--font-mono)" fill={isBest ? "var(--lap-record)" : "var(--app-text-muted)"}>{lap.lapNumber}</text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export interface RecapSample {
  recap: SessionRecap;
  session: Pick<SessionMeta, "sessionType" | "finishingPosition">;
}

type RecapSession = RecapSample["session"];

function RecapHeader({ recap, session }: { recap: SessionRecap; session: RecapSession }) {
  const position = session.finishingPosition;
  const previousBest = recap.personalBest?.previousBestSec;
  return (
    <div className="flex items-stretch gap-6">
      {position != null && (
        <div className="flex w-44 shrink-0 flex-col items-center justify-center rounded border border-app-accent bg-app-surface">
          <OverlayLabel>{m.streaming_finish()}</OverlayLabel>
          <div className="font-mono text-8xl font-bold leading-none tabular-nums text-app-accent">P{position}</div>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-2">
        <OverlayLabel>{session.sessionType ?? m.recap_latest_session()}</OverlayLabel>
        <h1 className="truncate text-6xl font-bold leading-tight">{recap.trackName}</h1>
        <p className="truncate text-3xl text-app-text-secondary">{recap.carName}</p>
      </div>
      <div className="flex w-[30rem] shrink-0 flex-col justify-center rounded border border-app-border bg-app-surface px-6">
        <div className="flex items-center gap-3">
          <OverlayLabel>{m.recap_best_lap()}</OverlayLabel>
          {recap.personalBest?.isNew === true && <span className="rounded px-2 py-0.5 text-app-label font-bold" style={{ backgroundColor: "var(--lap-record)", color: "var(--app-bg)" }}>{m.recap_new_pb()}</span>}
        </div>
        <div className="mt-2 font-mono text-7xl font-bold leading-none tabular-nums" style={{ color: "var(--lap-record)" }}>{formatOverlayLapTime(recap.bestLapSec ?? undefined)}</div>
        {previousBest != null && recap.bestLapSec !== null && (
          <div className="mt-2 font-mono text-app-heading tabular-nums text-app-text-muted">{m.streaming_previous_best()} {formatOverlayLapTime(previousBest)} ({formatOverlayDelta(recap.bestLapSec - previousBest)})</div>
        )}
      </div>
    </div>
  );
}

function recapStats(recap: SessionRecap, unit: OverlayConfig["unit"]): { label: string; value: string; color?: string; unit?: string }[] {
  const distance = recap.distanceM === null ? undefined : unit === "imperial" ? `${(recap.distanceM / 1609.344).toFixed(1)} mi` : `${(recap.distanceM / 1000).toFixed(1)} km`;
  const average = recap.lapsValid > 0 ? recap.timeOnTrackSec / recap.lapsValid : undefined;
  return [
    { label: m.recap_laps(), value: `${recap.lapsValid}/${recap.lapsTotal}` },
    { label: m.streaming_average_lap(), value: formatOverlayLapTime(average) },
    { label: m.recap_theoretical_best(), value: formatOverlayLapTime(recap.theoretical?.sumSec) },
    { label: m.recap_consistency(), value: recap.consistency ? `±${recap.consistency.stdDevSec.toFixed(2)}s` : DASH },
    { label: m.recap_improvement(), value: recap.improvementSec === null ? DASH : formatOverlayDelta(-recap.improvementSec, 2), color: recap.improvementSec ? "var(--delta-gain)" : undefined },
    { label: m.recap_time_on_track(), value: formatDuration(recap.timeOnTrackSec), unit: distance },
  ];
}

function RecapSectors({ recap }: { recap: SessionRecap }) {
  if (!recap.sectors) return <OverlayNotice>{m.streaming_sectors_waiting()}</OverlayNotice>;
  return (
    <div className="mt-3 flex flex-1 flex-col justify-center gap-3">
      {recap.sectors.map((sector) => {
        const status = SECTOR_STATUS[sector.status];
        return (
          <div key={sector.index} className="grid grid-cols-[4rem_minmax(0,1fr)_8rem] items-center gap-4 border-b border-app-border pb-3 last:border-b-0">
            <span className="font-mono text-2xl font-bold text-app-text-secondary">S{sector.index}</span>
            <div className="min-w-0">
              <div className="font-mono text-3xl font-bold tabular-nums" style={{ color: status.color }}>{sector.bestLapSec.toFixed(3)}</div>
              <div className="truncate text-app-detail font-semibold uppercase tracking-(--tracking-app-label)" style={{ color: status.color }}>{status.label()}</div>
            </div>
            <div className="text-right">
              <OverlayLabel>{m.streaming_session_best()}</OverlayLabel>
              <div className="font-mono text-app-heading tabular-nums">{sector.sessionBestSec.toFixed(3)}</div>
            </div>
          </div>
        );
      })}
      {recap.theoretical && recap.theoretical.deltaToBestSec > 0 && (
        <p className="text-app-subtext text-app-text-muted">
          <span className="font-mono font-bold text-app-text">{recap.theoretical.deltaToBestSec.toFixed(3)}s</span> {m.recap_left_on_table()}
        </p>
      )}
    </div>
  );
}

function RecapBody({ recap, session, unit }: { recap: SessionRecap; session: RecapSession; unit: OverlayConfig["unit"] }) {
  return (
    <div className="flex h-full flex-col gap-6 p-8">
      <RecapHeader recap={recap} session={session} />

      <div className="grid grid-cols-6 gap-4">
        {recapStats(recap, unit).map((stat) => (
          <div key={stat.label} className="rounded border border-app-border bg-app-surface px-5 py-4">
            <OverlayStat label={stat.label} value={stat.value} color={stat.color} valueClassName="text-4xl" />
            {stat.unit && <div className="mt-1 font-mono text-app-detail tabular-nums text-app-text-muted">{stat.unit}</div>}
          </div>
        ))}
      </div>

      <div className="flex min-h-0 flex-1 gap-6">
        <div className="flex min-w-0 flex-1 flex-col rounded border border-app-border bg-app-surface p-4">
          <OverlayLabel>{m.recap_pace()}</OverlayLabel>
          <div className="min-h-0 flex-1 pt-2"><LapChart recap={recap} /></div>
        </div>
        <div className="flex w-[36rem] shrink-0 flex-col rounded border border-app-border bg-app-surface p-4">
          <OverlayLabel>{m.recap_sectors()}</OverlayLabel>
          <RecapSectors recap={recap} />
        </div>
      </div>
    </div>
  );
}

/** `sample` is shown only by the setup preview, when the driver has no finished session yet. */
export function RecapWidget({ data, unit, sample }: { data: OverlayData; unit: OverlayConfig["unit"]; sample?: RecapSample }) {
  const storedGameId = useGameId();
  const liveGameId = data.simulator ?? storedGameId;
  // OBS browser sources have no selected game, so without live telemetry the newest session of any game is shown.
  const sessions = useSessions({ allGames: !liveGameId, gameId: liveGameId, pollMs: SESSION_POLL_MS });
  const session = latestFinishedSession(sessions.data, data.inputFrame?.sessionId);
  const recap = useSessionRecap(session?.id, session?.gameId ?? liveGameId);
  if (!session && sample && !sessions.isLoading) {
    return (
      <OverlayPanel title={m.streaming_recap_title()} className="text-app-body" meta={m.streaming_sample_data()}>
        <RecapBody recap={sample.recap} session={sample.session} unit={unit} />
      </OverlayPanel>
    );
  }
  return (
    <OverlayPanel title={m.streaming_recap_title()} className="text-app-body" meta={session ? parseUtcTimestamp(session.createdAt).toLocaleString() : undefined}>
      {!session ? <OverlayNotice>{sessions.isLoading ? m.streaming_waiting() : m.streaming_recap_no_session()}</OverlayNotice>
        : !recap.data ? <OverlayNotice>{m.streaming_waiting()}</OverlayNotice>
          : <RecapBody recap={recap.data} session={session} unit={unit} />}
    </OverlayPanel>
  );
}
