import type { LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { m } from "@raceiq/client-platform/messages";
import { cornerColor, LossMap, useLapLoss } from "@raceiq/session-analyse/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import { useMemo, useRef } from "react";
import type { OutlineGeometry } from "@/components/logbook/track-geometry";
import { hasTrackMap, TrackThumb, useMapSize } from "@/components/logbook/TrackMaps";
import { useOutline } from "@/components/logbook/use-logbook";
import { placeCornerLabels, samplesAlong } from "./corner-labels";
import { type LapPair, signedTime } from "./start-laps";

const LABEL_ROOM = { x: 84, y: 30 };
const STROKE = 4;
const ROAD_SAMPLES = 360;

const cornerValue = (lossS: number) => signedTime(lossS, 2);

/** The track outline. It keeps its place when the corners get their colors and times. */
function PairOutline({ geometry, loss }: { geometry: OutlineGeometry; loss: LapLoss | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const { width, height } = useMapSize(ref);
  const unit = Math.max(geometry.width / Math.max(1, width - 2 * LABEL_ROOM.x), geometry.height / Math.max(1, height - 2 * LABEL_ROOM.y));
  const left = (width * unit - geometry.width) / 2, top = (height * unit - geometry.height) / 2;
  const labels = useMemo(() => {
    if (!loss) return [];
    const road = samplesAlong(geometry.points, ROAD_SAMPLES).map(({ x, y }) => ({ x: (x + left) / unit, y: (y + top) / unit }));
    const last = Math.max(1, loss.deltaS.length - 1);
    const corners = loss.corners.map((corner) => ({ corner, frac: corner.apexIdx / last, text: `${corner.label} ${cornerValue(corner.lossS)}`, weight: Math.abs(corner.lossS) }));
    const places = placeCornerLabels(road, corners, width, height);
    return corners.map(({ corner }, index) => ({ corner, at: places[index]!, startFrac: corner.startIdx / last, endFrac: corner.endIdx / last }));
  }, [geometry, loss, width, height, unit, left, top]);
  const described = labels.length > 0
    ? { role: "img", "aria-label": m.compare_start_corner_map({ corners: labels.map(({ corner }) => `${corner.label} ${cornerValue(corner.lossS)}`).join(", ") }) }
    : { "aria-hidden": true };
  return (
    <div ref={ref} className="absolute inset-0">
      <svg {...described} data-testid="compare-start-map" viewBox={`${-left} ${-top} ${width * unit} ${height * unit}`} className="block h-full w-full overflow-visible">
        <path d={`${geometry.path}Z`} fill="none" stroke="var(--app-text)" strokeWidth={STROKE * unit} strokeLinejoin="round" />
        {labels.map(({ corner, startFrac, endFrac }) => (
          <path key={corner.index} d={geometry.path} pathLength={1} fill="none" stroke={cornerColor(corner)} strokeWidth={STROKE * unit} strokeLinejoin="round"
            strokeDasharray={`${endFrac - startFrac} 2`} strokeDashoffset={-startFrac}>
            <title>{`${corner.label} ${cornerValue(corner.lossS)}`}</title>
          </path>
        ))}
        {labels.map(({ corner, at }) => at && (
          <text key={corner.index} x={at.x * unit - left} y={(at.y + 4.5) * unit - top} fontSize={13 * unit} textAnchor="middle" className="tabular-nums">
            <tspan fill="var(--app-text-secondary)">{corner.label}</tspan>
            <tspan dx={5 * unit} fontWeight="var(--font-weight-semibold)" fill={cornerColor(corner)}>{cornerValue(corner.lossS)}</tspan>
          </text>
        ))}
      </svg>
    </div>
  );
}

const ignoreCorner = () => {};

/** The track of the start page, with the time lost or gained per corner once two clean laps are picked. */
export function PairTrackMap({ gameId, trackId, track, pair: { base, target } }: { gameId: GameId; trackId: string; track: TrackInfo | undefined; pair: LapPair }) {
  const comparable = !!base?.isValid && !!target?.isValid;
  const { set, edges, loss } = useLapLoss({ gameId, trackId, routeId: base?.freeRoamRun?.routeId, lapId: base?.id ?? 0, refId: comparable ? target.id : null });
  const { data: geometry } = useOutline(gameId, trackId, !!track?.hasOutline);
  if (geometry) return <PairOutline geometry={geometry} loss={comparable ? loss : null} />;
  if (track?.hasOutline) return null;
  if (comparable && set && loss) {
    return <LossMap gameId={gameId} trackId={trackId} set={set} lapId={base.id} loss={loss} edges={edges} onCorner={ignoreCorner} className="absolute inset-0 aspect-auto h-full min-h-0" />;
  }
  return hasTrackMap(track) ? <TrackThumb gameId={gameId} track={track} width={320} height={220} strokeWidth={STROKE} className="absolute inset-0 h-full w-full" /> : null;
}
