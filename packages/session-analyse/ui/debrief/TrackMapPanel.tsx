import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import { type PointerEvent, type ReactNode, useMemo, useState } from "react";
import { cornerLabelsAt, type TrackPath } from "../debrief-model";
import { CARD_CLASS, PanelHeader, type Priority, SECTOR_COLORS, type Sectors, SEVERITY_COLORS, SEVERITY_RANK } from "./shared";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";

/** Issues at one corner share a lap fraction, so each spot shows its worst severity. */
function issueMarkers(issues: readonly TuneIssue[]) {
  const worst = new Map<number, TuneIssue["severity"]>();
  for (const { distanceFrac, severity } of issues) {
    if (distanceFrac == null) continue;
    const current = worst.get(distanceFrac);
    if (current === undefined || SEVERITY_RANK[severity] > SEVERITY_RANK[current]) worst.set(distanceFrac, severity);
  }
  return [...worst];
}

const PATH_SAMPLES = 500;

interface TrackMapPanelProps {
  path: TrackPath | null;
  sectors: Sectors | undefined;
  sectorStarts: number[] | null;
  priorities: Priority[];
  issues: TuneIssue[] | undefined;
  corners: Parameters<typeof cornerLabelsAt>[0] | undefined;
  activeFraction: number | null;
  onHover: (fraction: number | null) => void;
  /** Tooltip body for the point under the pointer. */
  readout: ReactNode;
  className: string;
}

export function TrackMapPanel({ path, sectors, sectorStarts, priorities, issues, corners, activeFraction, onHover, readout, className }: TrackMapPanelProps) {
  const [hoveredSector, setHoveredSector] = useState<number | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number; flip: boolean } | null>(null);
  const samples = useMemo(() => (path ? Array.from({ length: PATH_SAMPLES + 1 }, (_, i) => ({ fraction: i / PATH_SAMPLES, ...path.at(i / PATH_SAMPLES) })) : []), [path]);
  const starts = sectors && sectorStarts?.length === sectors.length ? sectorStarts : null;
  const statusLabel = { record: m.recap_sector_record, "session-best": m.recap_sector_session_best, lost: m.recap_sector_lost };
  const markers = useMemo(() => issueMarkers(issues ?? []), [issues]);
  const markerFractions = [...priorities.flatMap(({ fraction }) => fraction ?? []), ...markers.map(([fraction]) => fraction)];
  const dimOthers = activeFraction != null && markerFractions.includes(activeFraction);
  const opacity = (fraction: number) => (dimOthers && fraction !== activeFraction ? 0.3 : 1);
  const scale = (fraction: number) => (fraction === activeFraction ? 1.5 : 1);

  const leave = () => {
    setPointer(null);
    onHover(null);
  };
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const matrix = event.currentTarget.getScreenCTM();
    if (!path || !matrix) return;
    const at = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    let nearest = samples[0]!;
    let distance = Infinity;
    for (const sample of samples) {
      const next = Math.hypot(sample.x - at.x, sample.z - at.y);
      if (next < distance) {
        nearest = sample;
        distance = next;
      }
    }
    if (distance > path.span * 0.1) return leave();
    const marker = markerFractions.find((fraction) => {
      const point = path.at(fraction);
      return Math.hypot(point.x - at.x, point.z - at.y) < path.span * 0.035;
    });
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left;
    setPointer({ x, y: event.clientY - box.top, flip: x > box.width / 2 });
    onHover(marker ?? nearest.fraction);
  };

  const cursor = path && activeFraction != null ? path.at(activeFraction) : null;
  const corner = activeFraction == null ? undefined : cornerLabelsAt(corners ?? [], [activeFraction])[0];
  return (
    <section aria-label={m.review_debrief_where_time_went()} className={`${CARD_CLASS} flex flex-col px-4.5 pt-5 pb-6 @4xl/workspace:px-7 @4xl/workspace:pb-7 ${className}`}>
      <PanelHeader title={m.review_debrief_where_time_went()}>
        <span className="text-app-compact text-app-text-muted">{m.review_debrief_where_time_went_hint()}</span>
      </PanelHeader>
      {path && (
        <div className="relative h-72 min-h-0 @4xl/workspace:h-auto @4xl/workspace:flex-1">
          <svg data-testid="debrief-track-map" viewBox={path.viewBox} role="img" aria-label={m.review_debrief_where_time_went()} className="absolute inset-0 size-full" onPointerMove={move} onPointerDown={move} onPointerLeave={leave}>
            <polyline points={path.section(0, 1)} fill="none" stroke="var(--app-border)" strokeWidth={18} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            {sectors && starts ? (
              sectors.map((sector, index) => (
                <polyline key={sector.index} points={path.section(starts[index]!, starts[index + 1] ?? 1)} fill="none" stroke={SECTOR_COLORS[sector.status]} strokeOpacity={hoveredSector == null || hoveredSector === sector.index ? 1 : 0.25} strokeWidth={hoveredSector === sector.index ? 10 : 7} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
              ))
            ) : (
              <polyline points={path.section(0, 1)} fill="none" stroke="var(--app-text-dim)" strokeWidth={7} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            )}
            {markers.map(([fraction, severity]) => {
              const point = path.at(fraction);
              return <circle key={fraction} data-testid="debrief-issue-marker" data-active={fraction === activeFraction} cx={point.x} cy={point.z} r={path.span * 0.014 * scale(fraction)} fill={SEVERITY_COLORS[severity]} stroke="var(--app-bg)" strokeWidth={1} opacity={opacity(fraction)} vectorEffect="non-scaling-stroke" />;
            })}
            {priorities.map(({ insight, fraction }, index) => {
              if (fraction == null) return null;
              const point = path.at(fraction);
              return (
                <g key={insight.id} data-testid="debrief-priority-marker" opacity={opacity(fraction)}>
                  <circle cx={point.x} cy={point.z} r={path.span * 0.03 * scale(fraction)} fill="var(--app-bg)" stroke="var(--app-accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                  <text x={point.x} y={point.z} textAnchor="middle" dominantBaseline="central" fontSize={path.span * 0.036 * scale(fraction)} fill="var(--app-text)">{index + 1}</text>
                </g>
              );
            })}
            {cursor && !dimOthers && <circle cx={cursor.x} cy={cursor.z} r={path.span * 0.018} fill="var(--app-accent)" stroke="var(--app-bg)" strokeWidth={2} vectorEffect="non-scaling-stroke" pointerEvents="none" />}
          </svg>
          {pointer && (
            <div role="tooltip" className="pointer-events-none absolute z-10 whitespace-nowrap rounded-md border border-app-border bg-app-bg px-2 py-1 text-app-compact text-app-text" style={{ left: pointer.x, top: pointer.y, transform: `translate(${pointer.flip ? "calc(-100% - 8px)" : "8px"}, -50%)` }}>
              {corner && <div className="font-semibold">{corner}</div>}
              {readout}
            </div>
          )}
        </div>
      )}
      {sectors && (
        <ul className="mt-4 grid auto-cols-fr grid-flow-col gap-x-4 border-t border-app-border pt-3">
          {sectors.map((sector) => (
            <li key={sector.index} className="-mx-2 flex min-w-0 flex-col gap-2 rounded-lg px-2 py-1 hover:bg-app-surface-hover" onPointerEnter={() => setHoveredSector(sector.index)} onPointerLeave={() => setHoveredSector(null)}>
              <span className="flex items-center gap-1.5 text-app-compact font-medium text-app-text-muted">
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: SECTOR_COLORS[sector.status] }} />
                S{sector.index}
              </span>
              <DotNumber value={sector.bestLapSec.toFixed(3)} className="text-xl leading-none text-app-text" />
              <span className="text-app-compact text-app-text-muted">{sector.status === "lost" ? `+${(sector.bestLapSec - sector.sessionBestSec).toFixed(3)}` : statusLabel[sector.status]()}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
