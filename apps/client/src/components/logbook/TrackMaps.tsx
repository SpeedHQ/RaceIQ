import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { InlineTrackMap } from "@raceiq/tracks-catalogue/ui";
import { TrackPhoto } from "@raceiq/client-platform/track-photo/TrackPhoto";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import type { GameId } from "@raceiq/shared/games/ids";
import { m } from "@raceiq/client-platform/messages";
import type { OutlineGeometry } from "./track-geometry";
import { useCorners, useOutline } from "./use-logbook";

const LEFT_COLOR = "var(--logbook-turn-left)";
const RIGHT_COLOR = "var(--app-accent)";

interface MapFrame {
  /** SVG units per CSS pixel at the frame's nominal size. */
  unit: number;
  viewBox: string;
}

function mapFrame({ width, height }: OutlineGeometry, frameWidth: number, frameHeight: number, padding: number): MapFrame {
  const unit = Math.max(width / (frameWidth - 2 * padding), height / (frameHeight - 2 * padding));
  const inset = padding * unit;
  return { unit, viewBox: `${-inset} ${-inset} ${width + 2 * inset} ${height + 2 * inset}` };
}

function useNearViewport(ref: RefObject<Element | null>): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || near) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true);
    }, { rootMargin: "300px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, near]);
  return near;
}

interface TrackThumbProps {
  gameId: GameId;
  track: TrackInfo;
  width: number;
  height: number;
  strokeWidth: number;
  padding?: number;
  className?: string;
}

function OutlineThumb({ gameId, track, width, height, strokeWidth, padding = 4, className }: TrackThumbProps) {
  const ref = useRef<SVGSVGElement>(null);
  const near = useNearViewport(ref);
  const { data: geometry, isPending } = useOutline(gameId, track.id, near);
  const frame = geometry && mapFrame(geometry, width, height, padding);
  return (
    <svg ref={ref} width={width} height={height} viewBox={frame?.viewBox} aria-hidden="true" data-outline={isPending ? "loading" : "settled"} className={`block ${className ?? ""}`}>
      {geometry && frame && <path d={`${geometry.path}Z`} fill="none" stroke="var(--app-text)" strokeWidth={strokeWidth * frame.unit} strokeLinejoin="round" />}
    </svg>
  );
}

export const hasTrackMap = (track: TrackInfo | undefined): track is TrackInfo => !!track && (track.hasOutline || !!track.mapUrl);

/** A track's published map, for layouts without an outline. LMU's files carry a white page and raw boundary colours, so they are restyled inline. */
function PublishedMap({ gameId, track, src, alt, strokeWidth, className }: { gameId: GameId; track: TrackInfo; src: string; alt: string; strokeWidth: number; className: string }) {
  if (track.category === "free-roam") return <InlineTrackMap src={src} alt={alt} layers="roads" interactive={false} className={className} />;
  if (gameId === "lmu") {
    return (
      <div style={{ "--logbook-map-stroke": strokeWidth } as CSSProperties} className="h-full w-full [&_.center-line]:[stroke-width:var(--logbook-map-stroke)] [&_.center-line]:[stroke:var(--app-text)]">
        <InlineTrackMap src={src} alt={alt} className={className} />
      </div>
    );
  }
  return <img src={src} alt={alt} loading="lazy" decoding="async" className={`object-contain ${className}`} />;
}

/** Small outline-only map. It loads once it is near the viewport. */
export function TrackThumb(props: TrackThumbProps) {
  const { gameId, track, width, height, className } = props;
  if (track.hasOutline) return <OutlineThumb {...props} />;
  if (!track.mapUrl) return null;
  return (
    <span className={`block ${className ?? ""}`} style={className ? undefined : { width, height }}>
      <PublishedMap gameId={gameId} track={track} src={track.mapUrl} alt="" strokeWidth={props.strokeWidth} className="h-full w-full" />
    </span>
  );
}

const LARGE_SIZE = { width: 700, height: 360 };
const LARGE_PADDING = 26;
const LARGE_STROKE = 4;
const START_TICK = 9;
const LABEL_OFFSET = 15;

/** The rendered size, so lines and corner numbers keep their size in pixels however large the map is. */
export function useMapSize(ref: RefObject<Element | null>) {
  const [size, setSize] = useState(LARGE_SIZE);
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      if (width > 0 && height > 0) setSize({ width, height });
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** The selected track with left and right corners coloured and numbered. It fills its positioned parent. */
export function CornerMap({ gameId, track }: { gameId: GameId; track: TrackInfo }) {
  const ref = useRef<HTMLDivElement>(null);
  // The track list leaves out LMU's outlines because reading all of them is slow; one is fine.
  const hasOutline = track.hasOutline || gameId === "lmu";
  return (
    <div ref={ref} className="absolute inset-0 overflow-hidden">
      {!hasOutline && track.mapUrl
        ? <PublishedMap gameId={gameId} track={track} src={track.mapUrl} alt={m.logbook_map_label({ track: track.name })} strokeWidth={LARGE_STROKE} className="h-full w-full" />
        : <CornerOutline hasOutline={hasOutline} gameId={gameId} track={track} frameRef={ref} />}
    </div>
  );
}

function CornerOutline({ hasOutline, gameId, track, frameRef }: { hasOutline: boolean; gameId: GameId; track: TrackInfo; frameRef: RefObject<Element | null> }) {
  const { width, height } = useMapSize(frameRef);
  const { data: geometry } = useOutline(gameId, track.id, hasOutline);
  const corners = useCorners(gameId, track.id, track.cornerCount === null ? null : geometry);
  if (!geometry) return null;
  const { unit, viewBox } = mapFrame(geometry, width, height, LARGE_PADDING);
  const { start, path } = geometry;
  const metresPerPixel = unit / geometry.scale;
  const view = {
    x: geometry.origin.x + geometry.width / geometry.scale / 2,
    z: geometry.origin.z + geometry.height / geometry.scale / 2,
    width: width * metresPerPixel,
    height: height * metresPerPixel,
  };
  const tickX = Math.sin(start.heading) * START_TICK * unit;
  const tickY = Math.cos(start.heading) * START_TICK * unit;
  return (
    <>
      <TrackPhoto gameId={gameId} trackId={track.id} view={view} />
      <svg viewBox={viewBox} role="img" aria-label={m.logbook_map_label({ track: track.name })} className="relative block h-full w-full">
        <path d={`${path}Z`} fill="none" stroke="var(--app-text)" strokeWidth={LARGE_STROKE * unit} strokeLinejoin="round" />
        {corners.map((corner) => (
          <path
            key={corner.startFrac}
            d={path}
            data-turn={corner.right ? "right" : "left"}
            pathLength={1}
            fill="none"
            stroke={corner.right ? RIGHT_COLOR : LEFT_COLOR}
            strokeWidth={LARGE_STROKE * unit}
            strokeDasharray={`${corner.endFrac - corner.startFrac} 2`}
            strokeDashoffset={-corner.startFrac}
          />
        ))}
        {corners.map((corner) => (
          <text
            key={corner.startFrac}
            x={corner.x + corner.outX * LABEL_OFFSET * unit}
            y={corner.y + (corner.outY * LABEL_OFFSET + 4) * unit}
            fontSize={(corners.length > 30 ? 8.5 : 11.5) * unit}
            textAnchor="middle"
            fill="var(--app-text-secondary)"
            stroke="var(--app-card)"
            strokeWidth={4 * unit}
            strokeLinejoin="round"
            paintOrder="stroke"
          >
            {corner.label}
          </text>
        ))}
        <path d={`M${start.x - tickX} ${start.y + tickY}L${start.x + tickX} ${start.y - tickY}`} stroke="var(--logbook-start-line)" strokeWidth={2 * unit} />
      </svg>
    </>
  );
}
