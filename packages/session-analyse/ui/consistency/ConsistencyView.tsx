import type { CornerZone, LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { useTrackBoundaries, useTrackCorners } from "@raceiq/client-platform/hooks/track-queries";
import { m } from "@raceiq/client-platform/messages";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useMemo, useState } from "react";
import { PANEL_CLASS } from "../debrief/shared";
import { extractEdges } from "../review/track-map-geometry";
import { LossStatus, UnrecordedNote } from "../time-loss/loss-parts";
import type { MapMode } from "../time-loss/map-modes";
import type { LapReview } from "../useLapReview";
import { ConsistencyChart } from "./ConsistencyChart";
import { type CoachingTarget, ConsistencyCornerCard } from "./ConsistencyCornerCard";
import { ConsistencyHeadline } from "./ConsistencyHeadline";
import { ConsistencyMap } from "./ConsistencyMap";
import { ConsistencyStrip } from "./ConsistencyStrip";
import { type Against, averageGap, consistencyLaps, countedLaps, sessionGaps } from "./gap-model";
import { type SessionTraces, useSessionTraces } from "./session-traces";

const PAGE_CLASS = "flex min-w-0 flex-col gap-3.5 px-4 pt-3.5 pb-4 @4xl/workspace:px-7 @4xl/workspace:pb-5 @5xl/workspace:h-full";
const NO_CORNERS: readonly CornerZone[] = [];

interface ConsistencyViewProps {
  review: LapReview;
  focusLap: LapMeta;
  /** Null when the game has no Coaching. */
  coaching: CoachingTarget | null;
}

/** How far each lap is from the driver's best lap, and where. */
export function ConsistencyView({ review: { gameId, laps }, focusLap, coaching }: ConsistencyViewProps) {
  const { valid, paceIds } = useMemo(() => consistencyLaps(laps, focusLap), [laps, focusLap]);
  if (valid.length < 2) return <div className={PAGE_CLASS}><p className={`${PANEL_CLASS} text-app-subtext text-app-text-muted`}>{m.consistency_needs_lap()}</p></div>;
  return <ComparedLaps gameId={gameId} focusLap={focusLap} valid={valid} paceIds={paceIds} coaching={coaching} />;
}

function ComparedLaps({ gameId, focusLap, valid, paceIds, coaching }: Pick<LapReview, "gameId"> & Pick<ConsistencyViewProps, "focusLap" | "coaching"> & ReturnType<typeof consistencyLaps>) {
  const { trackId } = focusLap;
  const { data: traces, isError, refetch } = useSessionTraces(valid);
  const { data: zones = NO_CORNERS, isLoading: zonesLoading } = useTrackCorners(trackId, gameId);
  const { data: bounds } = useTrackBoundaries(trackId, gameId, focusLap.freeRoamRun?.routeId);
  const edges = useMemo(() => extractEdges(bounds), [bounds]);
  const [mapMode, setMapMode] = useState<MapMode>("time");
  const [cursor, setCursor] = useState<number | null>(null);
  if (!traces || zonesLoading) return <div data-testid="consistency-view" className={PAGE_CLASS}><div className={PANEL_CLASS}><LossStatus failed={isError} onRetry={() => void refetch()} /></div></div>;
  return (
    <LoadedConsistency
      traces={traces} zones={zones} paceIds={paceIds} validCount={valid.length} coaching={coaching}
      gameId={gameId} trackId={trackId} edges={edges} mapMode={mapMode} onMapModeChange={setMapMode} cursor={cursor} onCursor={setCursor}
    />
  );
}

/** The corner the driver picked, or the one with the biggest loss. */
function useCornerPick(corners: LapLoss["corners"]) {
  const [picked, setPicked] = useState<number | null>(null);
  const worst = corners.reduce((lead, corner) => (corner.lossS > corners[lead]!.lossS ? corner.index : lead), 0);
  const selected = picked != null && picked < corners.length ? picked : worst;
  return { selected, corner: corners[selected], setPicked };
}

/** The two switches and the laps and corner they lead to. */
function useCompared(traces: SessionTraces, zones: readonly CornerZone[], paceIds: ReadonlySet<number>) {
  const [wantedAgainst, setAgainst] = useState<Against>("best");
  const [wantedLapId, setLapId] = useState<number | null>(null);
  const counted = useMemo(() => countedLaps(traces, paceIds), [traces, paceIds]);
  const hasTheoretical = zones.length > 0 && counted.length > 1;
  const against = hasTheoretical ? wantedAgainst : "best";
  const gaps = useMemo(() => sessionGaps({ traces, counted, zones, against }), [traces, counted, zones, against]);
  const average = useMemo(() => (gaps.averaged.length ? averageGap(traces, gaps, zones) : null), [traces, gaps, zones]);
  const lap = gaps.laps.find(({ trace }) => trace.lapId === wantedLapId) ?? (average ? null : gaps.laps[0]!);
  const drawn = useMemo(() => (lap ? [lap] : gaps.averaged), [lap, gaps]);
  const subject = lap ?? average!;
  const { selected, corner, setPicked } = useCornerPick(subject.loss.corners);
  const changeAgainst = (next: Against) => { setPicked(null); setAgainst(next); };
  const changeLap = (lapId: number | null) => { setPicked(null); setLapId(lapId); };
  return { against, changeAgainst, lap, changeLap, counted, hasTheoretical, gaps, subject, drawn, selected, corner, setPicked };
}

function CountedLapsNote({ counted, valid, recorded }: { counted: number; valid: number; recorded: number }) {
  if (counted >= valid) return null;
  return (
    <p data-testid="consistency-counted" className="text-app-detail text-app-text-secondary">
      {m.consistency_laps_counted({ count: counted, total: valid })} {counted < recorded && m.consistency_slow_left_out()}
    </p>
  );
}

function LoadedConsistency({ traces, zones, paceIds, validCount, coaching, gameId, trackId, edges, mapMode, onMapModeChange, cursor, onCursor }: {
  traces: SessionTraces;
  zones: readonly CornerZone[];
  paceIds: ReadonlySet<number>;
  validCount: number;
  coaching: CoachingTarget | null;
  gameId: LapReview["gameId"];
  trackId: string | undefined;
  edges: ReturnType<typeof extractEdges>;
  mapMode: MapMode;
  onMapModeChange: (mode: MapMode) => void;
  cursor: number | null;
  onCursor: (index: number | null) => void;
}) {
  const { against, changeAgainst, lap, changeLap, counted, hasTheoretical, gaps, subject, drawn, selected, corner, setPicked } = useCompared(traces, zones, paceIds);
  const { corners } = subject.loss;
  return (
    <div data-testid="consistency-view" className={PAGE_CLASS}>
      <section className={`${PANEL_CLASS} gap-4 @5xl/workspace:flex-1 @5xl/workspace:gap-2 @5xl/workspace:py-4`}>
        <ConsistencyHeadline against={against} onAgainstChange={changeAgainst} hasTheoretical={hasTheoretical} lap={lap?.trace ?? null} onLapChange={changeLap} gaps={gaps} lapTime={subject.trace.lapTime} />
        <UnrecordedNote loss={subject.loss} from={0.05} />
        {!corners.length && <p data-testid="time-loss-no-corners" className="text-app-detail text-app-text-secondary">{m.time_loss_no_corners()}</p>}
        <ConsistencyChart gameId={gameId} against={against} laps={drawn} reference={gaps.reference} corner={corner} cursor={cursor} onCursor={onCursor}
          note={<CountedLapsNote counted={counted.length} valid={validCount} recorded={traces.laps.length} />} />
      </section>
      {corner && <ConsistencyStrip corners={corners} selected={selected} onSelect={setPicked} />}
      <div className={`grid min-w-0 grid-cols-1 gap-3.5 @5xl/workspace:min-h-[22.75rem] @5xl/workspace:flex-[1.3] @5xl/workspace:grid-rows-[minmax(0,1fr)] ${corner ? "@5xl/workspace:grid-cols-[minmax(0,1fr)_400px]" : ""}`}>
        <ConsistencyMap gameId={gameId} trackId={trackId} lap={subject} reference={gaps.reference} stepMeters={traces.stepMeters} edges={edges} mode={mapMode} onModeChange={onMapModeChange} cursor={cursor} onCursor={onCursor} onCorner={setPicked} />
        {corner && <ConsistencyCornerCard gameId={gameId} against={against} corner={corner} laps={drawn} gaps={gaps} coaching={coaching} />}
      </div>
    </div>
  );
}
