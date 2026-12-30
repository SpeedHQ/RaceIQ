import type { ResolvedTrackGuide } from "@raceiq/shared/racing/tracks/guide/types";
import { countTurns, lapWrappedSegmentGroup, segmentDisplayNames, turnNumbers } from "@raceiq/shared/racing/tracks/segment-label";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { getLocale } from "@raceiq/client-platform/runtime";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";
import { fetchTrackGuide } from "../rpc";
import type { GameId } from "@raceiq/shared/games/ids";
import { formatTrackLengthKm } from "./format-track-length";
import type { TrackInfo as TrackInfoType, TrackSectors } from "@raceiq/shared/racing/tracks/track-info";

/**
 * The track's reference data, gathered in one place: what the circuit is, how
 * it's split, and which of it we actually hold.
 *
 * The corner names and turn numbers here are the same curated data the AI
 * analyst is given and the track map draws, so this doubles as the way to see
 * what the coach knows about a track before asking it anything.
 */

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0 rounded-app-card bg-app-card p-3.5 @3xl/workspace:px-[22px] @3xl/workspace:py-[18px]">
      <div className="mb-3 text-app-subtext text-app-text-muted">{label}</div>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="min-w-0 max-w-full text-3xl leading-none text-app-text">
          <DotNumber value={value} />
        </span>
        {hint && <span className="text-app-subtext text-app-text-muted">{hint}</span>}
      </div>
    </div>
  );
}

/** Curated vs auto-detected. Worth stating plainly — they aren't equivalent. */
function SourceBadge({ source }: { source: string }) {
  const curated = source === "shared";
  return (
    <span
      className={`text-app-caption px-1.5 py-0.5 rounded border font-mono leading-none ${
        curated ? "bg-status-success/15 border-status-success/50 text-status-success" : "bg-app-surface-alt/70 border-app-border text-app-text-dim"
      }`}
    >
      {curated ? m.trackinfo_source_curated() : m.trackinfo_source_auto()}
    </span>
  );
}

export function TrackInfoPanel({
  track,
  sectors,
  sectorBounds,
  segSource,
  gameId,
  onSegmentHover,
  onSectorHover,
}: {
  track: TrackInfoType;
  sectors: (TrackSectors & { source?: string }) | null;
  sectorBounds: { s1End: number; s2End: number } | null;
  segSource: string;
  gameId?: GameId | null;
  onSegmentHover?: (indices: readonly number[] | null) => void;
  onSectorHover?: (index: number | null) => void;
}) {
  // The expert guide the AI analyst is given for this track, if we have one.
  const trackKey = track.id;
  const locale = getLocale();
  const { data: guide } = useQuery<ResolvedTrackGuide | null>({
    queryKey: ["track-guide", trackKey, gameId ?? null, locale],
    queryFn: () => fetchTrackGuide(trackKey, gameId ?? undefined, locale),
    enabled: !!gameId,
    staleTime: 5 * 60 * 1000,
  });

  const units = useUnits(gameId ?? undefined);
  const segments = sectors?.segments ?? [];
  const labels = useMemo(() => segmentDisplayNames(segments), [segments]);
  const lapWrap = useMemo(() => lapWrappedSegmentGroup(segments), [segments]);
  const displayedSegments = useMemo(
    () =>
      segments.flatMap((segment, index) => {
        if (lapWrap?.lastIndex === index) return [];
        return [{ segment, index, name: lapWrap?.firstIndex === index ? lapWrap.group : labels[index] }];
      }),
    [segments, labels, lapWrap],
  );

  const corners = segments.filter((segment) => segment.type === "corner");
  const straights = segments.filter((segment) => segment.type === "straight");
  const turnCount = countTurns(corners);
  const displayedTurnCount = turnCount || track.cornersPerLap || 0;
  const displayedCornerSections = corners.length - (lapWrap && segments[lapWrap.firstIndex]?.type === "corner" ? 1 : 0);
  const displayedStraights = straights.length - (lapWrap && segments[lapWrap.firstIndex]?.type === "straight" ? 1 : 0);

  /** Which sector a segment falls in, by its midpoint. */
  const sectorOf = (startFrac: number, endFrac: number): 1 | 2 | 3 => {
    if (!sectorBounds) return 1;
    const mid = (startFrac + endFrac) / 2;
    if (mid < sectorBounds.s1End) return 1;
    if (mid < sectorBounds.s2End) return 2;
    return 3;
  };

  const cornersInSector = (n: 1 | 2 | 3) => displayedSegments.filter(({ segment }) => segment.type === "corner" && sectorOf(segment.startFrac, segment.endFrac) === n);


  return (
    <div className="space-y-7">
      <div className="grid grid-cols-3 gap-2 @3xl/workspace:gap-3.5">
        <Stat label={m.trackinfo_length()} value={track.lengthKm > 0 ? `${formatTrackLengthKm(track.lengthKm, gameId)} km` : "—"} />
        <Stat
          label={m.trackinfo_turns()}
          value={displayedTurnCount > 0 ? String(displayedTurnCount) : "—"}
          hint={corners.length > 0 ? m.trackinfo_sections({ n: String(displayedCornerSections) }) : displayedTurnCount > 0 ? m.trackinfo_official_layout_data() : undefined}
        />
        {gameId === "iracing" && track.pitRoadSpeedLimitMph != null && (
          <Stat label={m.trackinfo_pit_speed()} value={`${Math.round(units.fromMph(track.pitRoadSpeedLimitMph))} ${units.speedLabel}`} />
        )}
        {gameId === "iracing" && track.maxCars != null && track.maxCars > 0 && (
          <Stat label={m.trackinfo_max_cars()} value={String(track.maxCars)} />
        )}
        <Stat label={m.trackinfo_straights()} value={displayedStraights > 0 ? String(displayedStraights) : "—"} />
      </div>
      {gameId === "iracing" &&
        (track.rainEnabled || track.nightLighting || (track.numberPitStalls != null && track.numberPitStalls > 0)) && (
          <div className="flex flex-wrap gap-1">
            {track.rainEnabled && <span className="rounded border border-app-border bg-app-surface-alt px-1.5 py-0.5 text-app-caption text-app-text-muted">{m.trackinfo_rain_racing()}</span>}
            {track.nightLighting && <span className="rounded border border-app-border bg-app-surface-alt px-1.5 py-0.5 text-app-caption text-app-text-muted">{m.trackinfo_night_racing()}</span>}
            {track.numberPitStalls != null && track.numberPitStalls > 0 && <span className="rounded border border-app-border bg-app-surface-alt px-1.5 py-0.5 text-app-caption text-app-text-muted">{m.trackinfo_pit_stalls({ n: String(track.numberPitStalls) })}</span>}
          </div>
        )}
      {/* Sectors */}
      <div>
        <div className="mb-3.5 text-app-heading font-medium text-app-text">{m.trackdetail_sector_boundaries()}</div>
        {sectorBounds ? (
          <div className="grid grid-cols-1 gap-3.5 @3xl/workspace:grid-cols-3">
            {([1, 2, 3] as const).map((n) => {
              const from = n === 1 ? 0 : n === 2 ? sectorBounds.s1End : sectorBounds.s2End;
              const to = n === 1 ? sectorBounds.s1End : n === 2 ? sectorBounds.s2End : 1;
              const within = cornersInSector(n);
              return (
                <div
                  key={n}
                  tabIndex={onSectorHover ? 0 : undefined}
                  onMouseEnter={() => onSectorHover?.(n - 1)}
                  onMouseLeave={() => onSectorHover?.(null)}
                  onFocus={() => onSectorHover?.(n - 1)}
                  onBlur={() => onSectorHover?.(null)}
                  className="rounded-app-card bg-app-card px-[22px] pt-5 pb-6 hover:bg-app-card-raised focus-visible:outline focus-visible:outline-app-accent focus-visible:-outline-offset-2"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                    <span className="text-app-body font-medium text-app-text">S{n}</span>
                    <span className="text-app-label text-app-text-muted tabular-nums">
                      {(from * 100).toFixed(1)}% – {(to * 100).toFixed(1)}%
                    </span>
                  </div>
                  {within.length > 0 ? (
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-app-label text-app-text-dim">
                      {within.map(({ segment, index, name }) => (
                        <li key={`${segment.startFrac}-${segment.endFrac}-${index}`}>{name}</li>
                      ))}
                    </ul>
                  ) : (
                    <div className="mt-1 text-app-label text-app-text-dim">{m.trackinfo_no_named_corners()}</div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-app-subtext text-app-text-dim">{m.trackdetail_no_sector_data()}</div>
        )}
      </div>

      {/* Guide — the coaching knowledge the AI analyst is given */}
      {guide && (
        <div>
          <div className="mb-3.5 text-app-heading font-medium text-app-text">{m.trackinfo_guide()}</div>
          <div lang={guide.locale} className="max-w-[62ch] text-app-heading text-app-text-secondary">{guide.character}</div>
          {guide.corners.length > 0 && (
            <div className="mt-[18px] grid grid-cols-1 gap-3.5 @3xl/workspace:grid-cols-2">
              {guide.corners.map((c) => {
                const matchingSegments = segments.flatMap((segment, index) =>
                  segment.type === "corner" && turnNumbers(segment).some((number) => c.numbers?.includes(number)) ? [index] : [],
                );
                const canPreview = !!onSegmentHover && matchingSegments.length > 0;
                return (
                  <div
                    key={c.label}
                    tabIndex={canPreview ? 0 : undefined}
                    onMouseEnter={() => onSegmentHover?.(canPreview ? matchingSegments : null)}
                    onMouseLeave={() => onSegmentHover?.(null)}
                    onFocus={() => onSegmentHover?.(canPreview ? matchingSegments : null)}
                    onBlur={() => onSegmentHover?.(null)}
                    className="flex flex-col rounded-app-card bg-app-card px-[22px] pt-5 pb-6 hover:bg-app-card-raised focus-visible:outline focus-visible:outline-app-accent focus-visible:-outline-offset-2"
                  >
                    <div className="flex items-baseline gap-2 flex-wrap">
                      <span lang="en" className="text-app-body font-medium text-app-text">{c.label}</span>
                      {c.priority && (
                        <span className="text-app-label text-status-warning">
                          {m.trackinfo_priority()}
                        </span>
                      )}
                      <span lang={guide.locale} className="text-app-label text-app-text-dim">{c.type}</span>
                    </div>
                    <div lang={guide.locale} className="text-app-subtext text-app-text-secondary mt-1">{c.technique}</div>
                    <div className="mt-auto pt-2 text-app-label text-app-text-dim">
                      <span className="text-status-warning/80">{m.trackinfo_trap()}</span> <span lang={guide.locale}>{c.trap}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Segments */}
      <div>
        <div className="mb-3.5 flex items-center gap-2">
          <div className="text-app-heading font-medium text-app-text">{m.track_detail_segments()}</div>
          {segments.length > 0 && <SourceBadge source={segSource} />}
        </div>
        {segments.length > 0 ? (
          <div className="overflow-hidden rounded-app-card bg-app-card">
            <Table containerClassName="border-0">
              <TableHeader>
                <TableRow>
                  <TableHead className="bg-transparent first:pl-[22px] last:pr-[22px]">{m.trackinfo_col_section()}</TableHead>
                  <TableHead className="bg-transparent first:pl-[22px] last:pr-[22px]">{m.trackinfo_col_type()}</TableHead>
                  <TableHead className="bg-transparent first:pl-[22px] last:pr-[22px]">{m.trackinfo_col_direction()}</TableHead>
                  <TableHead className="bg-transparent first:pl-[22px] last:pr-[22px]">{m.trackinfo_col_sector()}</TableHead>
                  <TableHead className="bg-transparent first:pl-[22px] last:pr-[22px]">{m.trackinfo_col_lap_position()}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {displayedSegments.map(({ segment: s, index: i, name }) => {
                  const wrapped = lapWrap?.firstIndex === i ? segments[lapWrap.lastIndex] : undefined;
                  const segmentSectors = sectorBounds
                    ? [...new Set([...(wrapped ? [wrapped] : []), s].map((member) => `S${sectorOf(member.startFrac, member.endFrac)}`))].join("/")
                    : "—";
                  const lapPosition = wrapped
                    ? `${(wrapped.startFrac * 100).toFixed(1)}% – 100.0% + 0.0% – ${(s.endFrac * 100).toFixed(1)}%`
                    : `${(s.startFrac * 100).toFixed(1)}% – ${(s.endFrac * 100).toFixed(1)}%`;
                  return (
                    <TableRow
                      key={`${s.type}-${s.group ?? s.name}-${s.startFrac}`}
                      tabIndex={onSegmentHover ? 0 : undefined}
                      onMouseEnter={() => onSegmentHover?.([i, ...(wrapped ? [lapWrap!.lastIndex] : [])])}
                      onMouseLeave={() => onSegmentHover?.(null)}
                      onFocus={() => onSegmentHover?.([i, ...(wrapped ? [lapWrap!.lastIndex] : [])])}
                      onBlur={() => onSegmentHover?.(null)}
                      className="focus-visible:outline focus-visible:outline-app-accent focus-visible:-outline-offset-2"
                    >
                      <TableCell className="pl-[22px]">
                        <span className={s.type === "corner" ? "text-app-text" : "text-app-text-muted"}>
                          {s.type === "corner" ? "🔶" : "🔷"} {name}
                        </span>
                      </TableCell>
                      <TableCell className="text-app-text-muted">{s.type === "corner" ? m.trackinfo_type_corner() : m.trackinfo_type_straight()}</TableCell>
                      <TableCell className="text-app-text-muted">{s.direction === "left" ? m.trackinfo_dir_left() : s.direction === "right" ? m.trackinfo_dir_right() : "—"}</TableCell>
                      <TableCell className="text-right font-mono tabular-nums text-app-text-muted">{segmentSectors}</TableCell>
                      <TableCell className="text-right font-mono tabular-nums text-app-text-muted pr-[22px]">{lapPosition}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        ) : (
          <div className="text-app-subtext text-app-text-dim">{track.hasOutline ? m.trackinfo_no_segments() : m.trackdetail_no_outline_available()}</div>
        )}
      </div>
    </div>
  );
}
