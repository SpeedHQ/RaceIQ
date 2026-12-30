import { Link } from "@tanstack/react-router";
import { type CSSProperties, type ReactNode, useMemo } from "react";
import { ProcessingStatus } from "@raceiq/client-ui/ProcessingStatus";
import { SECTOR_COLORS, sectorLabel } from "@/components/sector-status";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { Skeleton } from "@raceiq/client-ui/skeleton";
import { useCarImageSource } from "@raceiq/client-platform/hooks/game-packs";
import { m } from "@raceiq/client-platform/messages";
import { CarArt } from "./CarArt";
import { formatBestLap, formatCount, formatDayTime, formatDistance, formatDriven, formatSector, inSentence, lapsLabel, NO_VALUE, runFacts, sessionResultLabel } from "./dashboard-format";
import { sectorGaps, sessionCleanDrivingScore } from "./dashboard-insights";
import { smoothTrack, trackCrossing, trackLabelPoint, trackPath, trackSection, trackShape } from "./dashboard-track";
import { Facts, Panel, PanelTitle } from "./panels";
import type { HomeDashboardProps, LatestActivity } from "./types";
import "./latest-activity.css";

const SECTORS_PER_ROW = 3;
/** Track names longer than this get a smaller size, so they stay on two lines. */
const LONG_NAME = 26;
/** Room around the outline for the road's edge and the sector labels, in drawing units. */
const MAP_MARGIN = 80;
const LABEL_OFFSET = 58;
const TICK_REACH = 24;
const START_REACH = 34;
/** More sectors than this drop their times to keep the gaps short. */
const DETAILED_SECTORS_UP_TO = 4;

type LatestActivityProps = Pick<HomeDashboardProps, "response" | "state" | "latest" | "imperial" | "onRefreshProcessing">;

/** The newest session across the top of the page, and its sector gaps below the `children`. */
export function LatestActivityPanel({ children, ...props }: LatestActivityProps & { children?: ReactNode }) {
  const { latest, state } = props;
  // A free-roam run has no recap sectors, nor has a session whose recording is not processed.
  const showGaps = latest ? !latest.session.run && (latest.processingLoading || isPrepared(latest)) && latest.recapState !== "error" : state === "loading";
  return <>
    <LatestCard {...props} />
    {children}
    {showGaps && <SectorGapsPanel recap={latest?.recap} />}
  </>;
}

function LatestCard({ response, state, latest, imperial, onRefreshProcessing }: LatestActivityProps) {
  const image = useCarImageSource(latest?.session.gameId, latest?.carImageUrl);
  if (!latest) return <NoLatestCard response={response} state={state} />;
  const { session, processing, processingLoading } = latest;
  const result = sessionResultLabel(session.sessionType, session.finishingPosition);
  const summary = [
    latest.carName,
    ...(result === NO_VALUE ? [] : [inSentence(result)]),
    formatDayTime(session.createdAt),
  ].join(", ");
  return <Panel span={12} className="latest-card">
    <PanelTitle>{m.home_dash_latest()}</PanelTitle>
    <div className="latest-card-main">
      <div className="latest-card-session">
        <h3 data-long={latest.trackName.length > LONG_NAME || undefined}>{latest.trackName}</h3>
        <p className="dash-secondary">{summary}</p>
        {image.src && <CarArt key={image.key} className="latest-car" gameId={session.gameId} src={image.src} onError={image.onError} />}
      </div>
      <SectorTrack latest={latest} />
    </div>
    <LatestActions latest={latest} />
    {isPrepared(latest)
      ? <LatestResult latest={latest} imperial={imperial} />
      : <ProcessingStatus className="latest-card-processing" processing={processing} loading={processingLoading} onRefresh={onRefreshProcessing} />}
  </Panel>;
}

function NoLatestCard({ response, state }: Pick<LatestActivityProps, "response" | "state">) {
  return <Panel span={12} className={state === "loading" ? "latest-card latest-card-loading" : "latest-card"}>
    <PanelTitle>{m.home_dash_latest()}</PanelTitle>
    {response
      ? <p className="latest-card-none">{m.home_no_sessions()}</p>
      : <h3 data-missing={state === "error" || undefined}><Skeleton loading={state === "loading"}>{NO_VALUE}</Skeleton></h3>}
  </Panel>;
}

function LatestActions({ latest: { analysePath, replayPath } }: { latest: LatestActivity }) {
  if (!analysePath && !replayPath) return null;
  return <div className="dash-actions">
    {analysePath && <Link className="dash-button" to={analysePath as never}>{m.home_dash_analyse()}</Link>}
    {replayPath && <Link className="dash-button" data-quiet to={replayPath as never}>{m.sessions_replay_lap()}</Link>}
  </div>;
}

export function isPrepared(latest: LatestActivity): boolean {
  return !latest.processingLoading && latest.processing?.state === "ready";
}

function LatestResult({ latest: { session, recap }, imperial }: { latest: LatestActivity; imperial: boolean }) {
  const run = session.run;
  const sectors = run
    ? run.sectorTimes.map((seconds, index) => ({ index: index + 1, seconds, status: null }))
    : recap?.sectors?.map((sector) => ({ index: sector.index, seconds: sector.bestLapSec, status: sector.status })) ?? [];
  const bestLap = formatBestLap(run ? run.lapTime : recap ? recap.bestLapSec : session.bestLapSeconds);
  return <div className="latest-card-result">
    <div className="dash-time-row">
      <span className="dash-time" data-missing={bestLap === NO_VALUE || undefined}><DotNumber value={bestLap} /></span>
      {recap?.personalBest?.isNew && <span className="dash-pb">{m.home_dash_new_pb()}</span>}
    </div>
    {sectors.length > 0 && <div className="dash-sectors" data-wrap={sectors.length > SECTORS_PER_ROW || undefined}>
      {sectors.map(({ index, seconds, status }) => <div key={index} title={status ? sectorLabel(status) : undefined} style={status ? { "--dash-sector": SECTOR_COLORS[status] } as CSSProperties : undefined}>S{index}<b>{formatSector(seconds)}</b></div>)}
    </div>}
    <Facts items={run ? runFacts(run, imperial) : sessionFacts(session, recap, imperial)} />
  </div>;
}

function sessionFacts(session: LatestActivity["session"], recap: LatestActivity["recap"], imperial: boolean): (readonly [string, ReactNode])[] {
  const laps = recap?.lapsTotal ?? session.lapCount;
  return [
    [lapsLabel(laps), formatCount(laps)],
    [m.home_dash_fact_clean(), recap ? `${formatCount(recap.lapsValid)} / ${formatCount(recap.lapsTotal)}` : NO_VALUE],
    [m.home_dash_fact_distance(), formatDistance(recap?.distanceM, imperial)],
    [m.home_dash_fact_on_track(), recap ? formatDriven(recap.timeOnTrackSec) : NO_VALUE],
    ...drivingScoreFacts(recap),
  ];
}

function drivingScoreFacts(recap: LatestActivity["recap"]): (readonly [string, ReactNode])[] {
  const driving = recap?.gameId === "iracing" ? sessionCleanDrivingScore(recap.sparkline) : null;
  if (driving?.score == null) return [];
  return [[
    m.home_dash_fact_score(),
    <span key="score" title={m.home_clean_driving_score_description({ clean: driving.clean, total: driving.completed })}>{driving.score}</span>,
  ]];
}

/** The track with each sector in the colour of its time below. */
function SectorTrack({ latest: { outline, sectorStarts, recap, trackName } }: { latest: LatestActivity }) {
  const track = useMemo(() => {
    const shape = trackShape(outline, 1);
    if (!shape) return null;
    const line = smoothTrack(shape);
    const sectors = sectorStarts && recap?.sectors ? recap.sectors.map(({ index, status }, position) => {
      const section = trackSection(line, sectorStarts[position]!, sectorStarts[position + 1] ?? 1);
      return { index, status, section, label: trackLabelPoint(section, line, LABEL_OFFSET) };
    }) : [];
    return { ...shape, line, sectors };
  }, [outline, sectorStarts, recap]);
  if (!track) return null;
  const { line, sectors, closed } = track;
  const road = trackPath(line, closed);
  return <svg className="latest-card-track" viewBox={`${-MAP_MARGIN} ${-MAP_MARGIN} ${track.width + 2 * MAP_MARGIN} ${track.height + 2 * MAP_MARGIN}`} role="img" aria-label={m.home_dash_track_map({ track: trackName })}>
    <path className="dash-track" d={road} stroke="var(--dash-map-bed)" strokeWidth={14} />
    <path className="dash-track" d={road} stroke="var(--dash-track)" strokeWidth={3} />
    {sectors.map(({ index, status, section }) => <path key={index} className="dash-track" d={trackPath(section, false)} stroke={SECTOR_COLORS[status]} strokeWidth={4}><title>{`S${index}, ${inSentence(sectorLabel(status))}`}</title></path>)}
    {sectors.slice(1).map(({ index, section }) => <path key={index} className="dash-track" d={trackPath(trackCrossing(section, TICK_REACH), false)} stroke="var(--app-text-secondary)" strokeWidth={2} />)}
    <path className="dash-track" d={trackPath(trackCrossing(line, START_REACH), false)} stroke="var(--app-text)" strokeWidth={4} />
    {sectors.map(({ index, label: [x, y] }) => <text key={index} x={x} y={y}>S{index}</text>)}
  </svg>;
}

/** How far each sector of the best lap was from the driver's fastest, in the colours of the track map. */
function SectorGapsPanel({ recap }: { recap: LatestActivity["recap"] }) {
  const gaps = useMemo(() => recap && sectorGaps(recap), [recap]);
  const largest = gaps ? Math.max(...gaps.sectors.map(({ gapSec }) => gapSec)) : 0;
  return <Panel span={12} className="dash-gaps">
    <PanelTitle aside={gaps ? <b>{formatGap(gaps.totalSec)}</b> : undefined}>{m.home_dash_sector_gaps()}</PanelTitle>
    {gaps === null
      ? <p className="dash-note">{m.home_dash_sector_gaps_unavailable()}</p>
      : <ul aria-busy={!gaps} data-dense={(gaps && gaps.sectors.length > DETAILED_SECTORS_UP_TO) || undefined}>
          {gaps
            ? gaps.sectors.map(({ index, status, bestLapSec, fastestSec, gapSec }) => <li key={index} style={{ "--dash-gap": SECTOR_COLORS[status], "--dash-gap-width": `${largest > 0 ? gapSec / largest * 100 : 0}%` } as CSSProperties}>
                <span>S{index}<small>{sectorLabel(status)}</small></span><b>{formatGap(gapSec)}</b><i />
                {gaps.sectors.length <= DETAILED_SECTORS_UP_TO && <><small>{m.recap_best_lap()} <span>{formatSector(bestLapSec)}</span></small><small>{m.label_best()} <span>{formatSector(fastestSec)}</span></small></>}
              </li>)
            : [1, 2, 3].map((row) => <li key={row}><span><Skeleton className="w-24" /></span><b><Skeleton className="w-12" /></b><i /></li>)}
        </ul>}
    {gaps && <p className="dash-gaps-total"><span>{m.home_dash_sector_gaps_total()}</span><b><DotNumber value={formatBestLap(gaps.bestSectorsSec)} /></b></p>}
  </Panel>;
}

const formatGap = (seconds: number) => `${seconds > 0 ? "+" : ""}${seconds.toFixed(3)} s`;
