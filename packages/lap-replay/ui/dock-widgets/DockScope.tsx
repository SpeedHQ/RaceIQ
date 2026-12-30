import { useSyncExternalStore } from "react";
import { formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import { m } from "@raceiq/client-platform/messages";
import type { ReplaySession, SpectateController, SpectateSegment } from "@raceiq/lap-replay-contracts";
import { windowIndexAt, type LapAnalytics } from "../spectate-analytics";
import { useSegmentTime } from "../use-segment-times";
import { LAP_COLORS } from "./charts";
import { cursorDistances, useLapAnalytics } from "./useLapAnalytics";

function DockLapKey() {
  return <span className="flex shrink-0 items-center gap-2.5 text-app-label font-semibold">
    <span className="flex items-center gap-1" style={{ color: LAP_COLORS.a }}><span aria-hidden className="size-2 rounded-sm bg-current" />A</span>
    <span className="flex items-center gap-1" style={{ color: LAP_COLORS.b }}><span aria-hidden className="size-2 rounded-sm bg-current" />B</span>
  </span>;
}

/** Seconds lap A took over lap B in a section; null when either lap has no time for it. */
function sectionDelta(a: LapAnalytics, b: LapAnalytics | null, index: number) {
  const timeA = a.stats[index]?.time ?? null, timeB = b?.stats[index]?.time ?? null;
  return timeA === null || timeB === null ? null : timeA - timeB;
}
function deltaColor(delta: number | null) {
  if (delta === null || Number(Math.abs(delta).toFixed(3)) === 0) return undefined;
  return delta < 0 ? "var(--delta-gain)" : "var(--delta-loss)";
}

function ScopeDelta({ delta }: { delta: number | null }) {
  return <span className="flex shrink-0 items-baseline gap-1.5">
    <span className="text-app-label text-app-text-muted">A − B</span>
    <span data-dock-scope-delta className="text-app-body font-semibold tabular-nums" style={{ color: deltaColor(delta) }}>
      {formatSignedSeconds(delta)}
    </span>
  </span>;
}

/** Names the section under each lap's cursor once for a whole dock page, with the lap key and the time lap A gained or lost in it. One lap shows its own time in the section. */
export function DockScope({ pair, controller, segments }: { pair: ReplaySession; controller: SpectateController; segments: readonly SpectateSegment[] }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const { windows, a, b } = useLapAnalytics(pair, segments);
  const { distanceA, distanceB } = cursorDistances(snapshot, a, b);
  const index = windowIndexAt(windows, distanceA);
  const indexB = b ? windowIndexAt(windows, distanceB) : index;
  const sectionName = (at: number) => windows[at] ? windows[at]!.name || m.label_lap() : m.spectate_analytics_outside();
  const split = indexB !== index;
  const delta = split ? null : sectionDelta(a, b, index);
  const time = useSegmentTime(pair.a, segments, windows[index]);
  return <div data-dock-scope={windows[index]?.name ?? ""} className="flex h-11 min-w-0 items-center gap-3 px-3.5 text-app-detail">
    <span className="min-w-0 flex-1 truncate text-app-body font-semibold">{split ? m.spectate_stats_scope_split({ a: sectionName(index), b: sectionName(indexB) }) : sectionName(index)}</span>
    {!b && time !== null && <span data-dock-scope-time className="shrink-0 text-app-body font-semibold tabular-nums">{time.toFixed(3)} s</span>}
    {b && <DockLapKey />}
    {b && (delta !== null || split) && <ScopeDelta delta={delta} />}
  </div>;
}
