import { useMemo, useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";
import type { TimeAttackRouteResponse } from "../../../contracts/time-attack";
import { InlineTrackMap } from "../InlineTrackMap";

const GATE_PX = 22;
/** Gate badges sit this far (screen px) beside the road, joined to their gate by a leader line, so they never cover the route. */
const GATE_OFFSET_PX = 30;
/** World metres probed either side of a gate to choose the side with less route on it. */
const GATE_SIDE_PROBE_M = 40;

/** Gate badges stay muted: a surface fill with a coloured ring says start, finish or checkpoint. */
const GATE_STYLE = {
  start: "border-status-success bg-app-surface-alt text-status-success",
  finish: "border-status-danger bg-app-surface-alt text-status-danger",
  checkpoint: "border-white bg-app-surface-alt text-app-text",
};

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-lg border border-app-border bg-app-surface/50 px-3 py-1.5">
      <span className="text-app-label text-app-text-muted">{label}</span>
      <span className="ml-auto text-app-subtext font-medium text-app-text tabular-nums">{value}</span>
    </div>
  );
}

/** A route's road map with its generated facts: length, corners, per-leg figures and the corner/straight segments. */
export function TimeAttackRouteInfo({ route, mapUrl, mapAlt }: { route: TimeAttackRouteResponse["route"]; mapUrl: string | null; mapAlt: string }) {
  /** Inclusive `path` index range of the hovered segment or leg, drawn over the route line. */
  const [hovered, setHovered] = useState<{ startIndex: number; endIndex: number } | null>(null);
  const { path, gates, segments, legs } = route;
  // The map opens fitted to the route.
  const focus = useMemo(() => {
    const xs = path.map((point) => point.x);
    const zs = path.map((point) => point.z);
    return { bounds: { minX: Math.min(...xs), minY: Math.min(...zs), maxX: Math.max(...xs), maxY: Math.max(...zs) }, nonce: 1 };
  }, [path]);
  // Distance along the path at every point; legs carry metres, the highlight needs path indices.
  const distances = useMemo(() => {
    const along = [0];
    for (let index = 1; index < path.length; index++) along.push(along[index - 1]! + Math.hypot(path[index]!.x - path[index - 1]!.x, path[index]!.z - path[index - 1]!.z));
    return along;
  }, [path]);
  const indexAt = (metres: number) => {
    const index = distances.findIndex((distance) => distance >= metres);
    return index === -1 ? path.length - 1 : index;
  };
  // Each gate's badge side: the road normal at the gate, pointing away from the rest of the route.
  const gateNormals = useMemo(() => gates.map((gate) => {
    let nearest = 0;
    path.forEach((point, index) => {
      if (Math.hypot(point.x - gate.x, point.z - gate.z) < Math.hypot(path[nearest]!.x - gate.x, path[nearest]!.z - gate.z)) nearest = index;
    });
    const before = path[Math.max(0, nearest - 2)]!;
    const after = path[Math.min(path.length - 1, nearest + 2)]!;
    const length = Math.hypot(after.x - before.x, after.z - before.z) || 1;
    const normal = { x: -(after.z - before.z) / length, z: (after.x - before.x) / length };
    const crowding = (sign: number) => {
      const probe = { x: gate.x + normal.x * sign * GATE_SIDE_PROBE_M, z: gate.z + normal.z * sign * GATE_SIDE_PROBE_M };
      return path.filter((point) => Math.hypot(point.x - probe.x, point.z - probe.z) < GATE_SIDE_PROBE_M).length;
    };
    const sign = crowding(1) <= crowding(-1) ? 1 : -1;
    return { x: normal.x * sign, z: normal.z * sign };
  }), [gates, path]);
  const cornerCount = segments.filter((segment) => segment.kind === "corner").length;
  const hover = (range: { startIndex: number; endIndex: number } | null) => ({
    tabIndex: 0,
    onMouseEnter: () => setHovered(range),
    onMouseLeave: () => setHovered(null),
    onFocus: () => setHovered(range),
    onBlur: () => setHovered(null),
    className: "focus-visible:outline focus-visible:outline-app-accent focus-visible:-outline-offset-2",
  });

  return (
    <div className="grid shrink-0 grid-cols-1 gap-3 @3xl/workspace:min-h-0 @3xl/workspace:flex-1 @3xl/workspace:shrink @3xl/workspace:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @3xl/workspace:grid-rows-[minmax(0,1fr)] @3xl/workspace:overflow-hidden" data-testid="time-attack-route-info">
      {mapUrl ? <InlineTrackMap
        src={mapUrl}
        alt={mapAlt}
        layers="roads"
        className="h-72 rounded-lg border border-app-border bg-app-bg @3xl/workspace:h-full"
        focus={focus}
        overlay={(project, zoom) => {
          const toPoints = (points: readonly { x: number; z: number }[]) =>
            points
              .map((point) => {
                const { left, top } = project(point.x, point.z);
                return `${left},${top}`;
              })
              .join(" ");
          // Badge centre beside each gate: the gate's world normal turned into a fixed screen offset.
          const badges = gates.map((gate, index) => {
            const at = project(gate.x, gate.z);
            const toward = project(gate.x + gateNormals[index]!.x, gate.z + gateNormals[index]!.z);
            const length = Math.hypot(toward.left - at.left, toward.top - at.top) || 1;
            const offset = GATE_OFFSET_PX / zoom / length;
            return { at, left: at.left + (toward.left - at.left) * offset, top: at.top + (toward.top - at.top) * offset };
          });
          return (
            <>
              {/* The driving line along the roads, under the gate badges. */}
              <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden="true" data-testid="time-attack-route-line">
                <polyline points={toPoints(path)} fill="none" stroke="white" strokeWidth={3 / zoom} strokeLinecap="round" strokeLinejoin="round" />
                {hovered && (
                  <polyline
                    points={toPoints(path.slice(hovered.startIndex, hovered.endIndex + 1))}
                    data-testid="time-attack-route-highlight"
                    fill="none"
                    stroke="var(--app-accent)"
                    strokeWidth={5 / zoom}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
                {badges.map(({ at, left, top }, index) => (
                  <g key={index} data-testid="time-attack-gate-leader">
                    <line x1={at.left} y1={at.top} x2={left} y2={top} stroke="var(--app-text-muted)" strokeWidth={1.5 / zoom} />
                    <circle cx={at.left} cy={at.top} r={3 / zoom} fill="var(--app-text-muted)" />
                  </g>
                ))}
              </svg>
              {gates.map((gate, index) => {
                const { left, top } = badges[index]!;
                const label = gate.kind === "start" ? m.time_attack_gate_start() : gate.kind === "finish" ? m.common_finish() : String(index);
                return (
                  <span
                    key={`${gate.kind}-${index}`}
                    data-gate-kind={gate.kind}
                    title={label}
                    aria-label={label}
                    className={`absolute z-10 flex items-center justify-center rounded-full border-2 text-app-caption font-bold shadow ${GATE_STYLE[gate.kind]}`}
                    style={{ left, top, width: GATE_PX, height: GATE_PX, transform: `translate(-50%, -50%) scale(${1 / zoom})` }}
                  >
                    {gate.kind === "checkpoint" ? label : gate.kind === "start" ? "S" : "F"}
                  </span>
                );
              })}
            </>
          );
        }}
      /> : <div className="flex h-72 items-center justify-center rounded-lg border border-app-border bg-app-bg text-app-subtext text-app-text-dim @3xl/workspace:h-full">{m.trackdetail_no_outline_available()}</div>}
      <div className="min-w-0 space-y-4 @3xl/workspace:min-h-0 @3xl/workspace:overflow-auto" data-testid="time-attack-route-facts">
        <div className="grid grid-cols-1 gap-2 @3xl/workspace:grid-cols-2">
          <Stat label={m.trackinfo_length()} value={`${(route.lengthM / 1000).toFixed(2)} km`} />
          <Stat label={m.trackinfo_turns()} value={String(cornerCount)} />
        </div>

        {route.sectors.length > 0 && (
          <div>
            <div className="mb-1.5 text-app-label text-app-text-muted">{m.trackdetail_sector_boundaries()}</div>
            <div className="grid grid-cols-1 gap-2 @3xl/workspace:grid-cols-3" data-testid="time-attack-sectors">
              {route.sectors.map((sector) => {
                const interaction = hover({ startIndex: sector.startIndex, endIndex: sector.endIndex });
                return (
                  <div
                    key={sector.number}
                    {...interaction}
                    data-testid={`time-attack-sector-${sector.number}`}
                    className={`rounded-lg border border-app-border bg-app-surface/50 px-3 py-2 hover:bg-app-surface-hover ${interaction.className}`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-app-body font-medium text-app-text">S{sector.number}</span>
                      <span className="text-app-label text-app-text-secondary whitespace-nowrap" data-testid="time-attack-sector-gates">
                        {`${sector.fromGate === 0 ? "S" : sector.fromGate} → ${sector.toGate === gates.length - 1 ? "F" : sector.toGate}`}
                      </span>
                      <span className="ml-auto text-app-label text-app-text-muted tabular-nums">
                        {Math.round(sector.startM)} – {Math.round(sector.endM)} m
                      </span>
                    </div>
                    {sector.corners.length > 0 ? (
                      <div className="mt-1 text-app-label text-app-text-dim">{sector.corners.map((corner) => `T${corner}`).join(", ")}</div>
                    ) : (
                      <div className="mt-1 text-app-label text-app-text-dim">{m.trackinfo_no_named_corners()}</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <div className="mb-1.5 text-app-label text-app-text-muted">{m.time_attack_legs()}</div>
          <Table data-testid="time-attack-legs">
            <TableHeader>
              <TableRow>
                <TableHead>{m.time_attack_col_leg()}</TableHead>
                <TableHead className="text-right">{m.time_attack_col_distance_m()}</TableHead>
                <TableHead className="text-right">{m.time_attack_col_corners()}</TableHead>
                <TableHead className="text-right">{m.time_attack_col_longest_straight_m()}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {legs.map((leg, index) => (
                <TableRow key={index} data-testid="time-attack-leg" {...hover({ startIndex: indexAt(leg.startM), endIndex: indexAt(leg.endM) })}>
                  <TableCell className="whitespace-nowrap text-app-text">{`${index === 0 ? "S" : index} → ${index === legs.length - 1 ? "F" : index + 1}`}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{Math.round(leg.distanceM)}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{leg.corners}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{Math.round(leg.longestStraightM)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        <div>
          <div className="mb-1.5 text-app-label text-app-text-muted">{m.track_detail_segments()}</div>
          <Table data-testid="time-attack-segments">
            <TableHeader>
              <TableRow>
                <TableHead>{m.trackinfo_col_section()}</TableHead>
                <TableHead>{m.trackinfo_col_type()}</TableHead>
                <TableHead>{m.trackinfo_col_direction()}</TableHead>
                <TableHead className="text-right">{m.time_attack_col_position_m()}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {segments.map((segment, index) => (
                <TableRow key={index} data-testid="time-attack-segment" data-segment-kind={segment.kind} {...hover(segment)}>
                  <TableCell>
                    <span className={segment.kind === "corner" ? "text-app-text" : "text-app-text-muted"}>
                      {segment.kind === "corner" ? `🔶 T${segment.number}` : `🔷 ${m.trackinfo_type_straight()}`}
                    </span>
                  </TableCell>
                  <TableCell className="text-app-text-muted">{segment.kind === "corner" ? m.trackinfo_type_corner() : m.trackinfo_type_straight()}</TableCell>
                  <TableCell className="text-app-text-muted">{segment.direction === "left" ? m.trackinfo_dir_left() : segment.direction === "right" ? m.trackinfo_dir_right() : "—"}</TableCell>
                  <TableCell className="whitespace-nowrap text-right font-mono tabular-nums text-app-text-muted">{`${Math.round(segment.startM)} – ${Math.round(segment.endM)}`}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}
