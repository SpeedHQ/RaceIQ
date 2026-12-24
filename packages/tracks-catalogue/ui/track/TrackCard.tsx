import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { useTracksCatalogueHost } from "../host";
import type { GameId } from "@raceiq/shared/games/ids";
import { formatTrackLengthKm } from "./format-track-length";
import type { TrackInfo } from "../../contracts/types";
import { InlineTrackMap } from "./InlineTrackMap";
import { NO_TRACK_OUTLINE, parseTrackOutline, type ParsedTrackOutline } from "./outline-state";

export const TRACK_CARD_SHELL_CLASS = "w-full border border-app-border rounded-lg overflow-hidden bg-app-surface/50";
/** Track card grid: as many columns of at least 18rem as fit, so a wide screen adds columns instead of stretching cards. */
export const TRACK_CARD_GRID_CLASS = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-3";
const trackCardVisibilityCallbacks = new WeakMap<Element, () => void>();
let trackCardVisibilityObserver: IntersectionObserver | null = null;

function observeTrackCardVisibility(element: Element, onVisible: () => void): (() => void) | undefined {
  if (typeof IntersectionObserver === "undefined") {
    onVisible();
    return undefined;
  }
  if (!trackCardVisibilityObserver) {
    trackCardVisibilityObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const callback = trackCardVisibilityCallbacks.get(entry.target);
          if (!callback) continue;
          trackCardVisibilityObserver?.unobserve(entry.target);
          trackCardVisibilityCallbacks.delete(entry.target);
          callback();
        }
      },
      { rootMargin: "300px" },
    );
  }
  trackCardVisibilityCallbacks.set(element, onVisible);
  trackCardVisibilityObserver.observe(element);
  return () => {
    trackCardVisibilityObserver?.unobserve(element);
    trackCardVisibilityCallbacks.delete(element);
  };
}

function CountPill({ count, activeClass, singular, plural }: { count: number; activeClass: string; singular: string; plural: string }) {
  return (
    <span className={`text-app-caption px-1.5 py-0.5 rounded border font-mono leading-none ${count > 0 ? activeClass : "bg-app-surface-alt/70 border-app-border text-app-text-dim"}`}>
      {count} {count === 1 ? singular : plural}
    </span>
  );
}

function SetupGuideCounts({ setupCount, guideCount }: { setupCount?: number; guideCount?: number }) {
  const { m } = useTracksCatalogueHost();
  if (setupCount === undefined && guideCount === undefined) return null;
  return (
    <div className="absolute bottom-1.5 right-1.5 flex flex-col items-end gap-1 pointer-events-none">
      {setupCount !== undefined && (
        <CountPill count={setupCount} activeClass="bg-status-success/15 border-status-success/50 text-status-success" singular={m.trackcard_setup_count()} plural={m.trackcard_setup_counts()} />
      )}
      {guideCount !== undefined && (
        <CountPill count={guideCount} activeClass="bg-status-warning/15 border-status-warning/50 text-status-warning" singular={m.trackcard_guide_count()} plural={m.trackcard_guide_counts()} />
      )}
    </div>
  );
}

function LapCountBadge({ track, countLabel }: { track: TrackInfo; countLabel?: string | null }) {
  const { m } = useTracksCatalogueHost();
  if (countLabel === null) return null;
  const lapCount = track.lapCount ?? 0;
  return (
    <span className="shrink-0 text-app-label px-1.5 py-0.5 rounded bg-app-surface-alt border border-app-border text-app-text-muted">
      {countLabel ?? `${lapCount} ${lapCount === 1 ? m.trackcard_lap_singular() : m.pitwindow_laps()}`}
    </span>
  );
}

/** `countLabel` replaces the "N laps" badge; `null` hides it. */
export function TrackCardVisual({ track, map, setupCount, guideCount, gameLabel, countLabel, gameId }: { track: TrackInfo; map?: ReactNode; setupCount?: number; guideCount?: number; gameLabel?: string; countLabel?: string | null; gameId?: GameId | null }) {
  const { countryName, m } = useTracksCatalogueHost();
  const place = [track.location, countryName(track.country)].filter(Boolean).join(", ");
  const metadata = [track.variant, place, track.lengthKm > 0 ? `${formatTrackLengthKm(track.lengthKm, gameId)} km` : ""].filter(Boolean).join(" · ");
  return (
    <>
      <div className="p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="text-app-body font-medium text-app-text">{track.name}</div>
          <LapCountBadge track={track} countLabel={countLabel} />
        </div>
        <div className="text-app-label text-app-text-muted">{metadata}</div>
      </div>
      <div className="bg-app-bg relative" style={{ height: 150 }}>
        {map ?? <div className="flex items-center justify-center h-full text-app-subtext text-app-text-dim">{m.trackcard_no_outline()}</div>}
        {gameLabel && <span className="absolute top-1.5 left-1.5 text-app-caption px-1.5 py-0.5 rounded bg-app-surface/90 border border-app-border text-app-text-muted">{gameLabel}</span>}
        <SetupGuideCounts setupCount={setupCount} guideCount={guideCount} />
      </div>
    </>
  );
}

function TrackThumbnail({ track, gameId, hasOutline, canvasRef }: { track: TrackInfo; gameId?: GameId | null; hasOutline: boolean; canvasRef: RefObject<HTMLCanvasElement | null> }) {
  const { m } = useTracksCatalogueHost();
  if (hasOutline) return <canvas ref={canvasRef} className="w-full h-full" />;
  if (!track.mapUrl) return undefined;
  const alt = m.trackdetail_map_alt({ track: track.name, variant: track.variant });
  if (track.category === "free-roam") return <InlineTrackMap src={track.mapUrl} alt={alt} layers="roads" interactive={false} className="w-full h-full p-3" />;
  if (gameId === "lmu") return <InlineTrackMap src={track.mapUrl} alt={alt} className="w-full h-full p-3" />;
  return <img src={track.mapUrl} alt={alt} className="w-full h-full object-contain p-3" loading="lazy" decoding="async" />;
}

/** TrackCard — Gallery thumbnail: fetches outline by native track ID and renders a small static track map. */
export function TrackCard({
  track,
  onSelect,
  gameId,
  setupCount,
  guideCount,
}: {
  track: TrackInfo;
  onSelect: (t: TrackInfo) => void;
  gameId?: GameId | null;
  setupCount?: number;
  guideCount?: number;
}) {
  const { drawTrack, Button, operations } = useTracksCatalogueHost();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cardRef = useRef<HTMLButtonElement>(null);
  const [outlineVisible, setOutlineVisible] = useState(false);
  const [parsedOutline, setParsedOutline] = useState<ParsedTrackOutline | null>(null);
  const { points: outline, pitLines } = parsedOutline ?? NO_TRACK_OUTLINE;

  useEffect(() => {
    if (!track.hasOutline || !cardRef.current) return;
    return observeTrackCardVisibility(cardRef.current, () => setOutlineVisible(true));
  }, [track.hasOutline]);

  useEffect(() => {
    if (!track.hasOutline || !outlineVisible) return;
    operations.outline(track.id, gameId ?? undefined)
      .then((data) => setParsedOutline(parseTrackOutline(data)))
      .catch(() => setParsedOutline(NO_TRACK_OUTLINE));
  }, [track.id, track.hasOutline, gameId, outlineVisible]);

  useEffect(() => {
    if (!outline || !canvasRef.current) return;
    drawTrack(canvasRef.current, outline, false, { pitLines });
  }, [outline, pitLines]);

  const map = !outline && !track.mapUrl ? undefined : <TrackThumbnail track={track} gameId={gameId} hasOutline={Boolean(outline)} canvasRef={canvasRef} />;

  return (
    <Button
      variant="plain"
      size="content"
      type="button"
      ref={cardRef}
      data-testid={`track-card-${track.id}`}
      data-outline={!track.hasOutline ? "none" : parsedOutline ? "settled" : "loading"}
      className={`${TRACK_CARD_SHELL_CLASS} text-left cursor-pointer transition-all hover:border-app-border-hover hover:bg-app-surface-hover/50`}
      onClick={() => onSelect(track)}
    >
      <TrackCardVisual track={track} map={map} setupCount={setupCount} guideCount={guideCount} gameId={gameId} />
    </Button>
  );
}
