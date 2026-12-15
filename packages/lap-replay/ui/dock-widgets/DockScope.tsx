import { useMemo, useSyncExternalStore } from "react";
import { formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import { useMessages } from "../host";
import type { ReplaySession, SpectateController, SpectateSegment } from "@raceiq/lap-replay-contracts";
import { windowIndexAt } from "../spectate-analytics";
import { LAP_COLORS } from "./charts";
import { sharedReadings, sharedWindows } from "./readings";

/** The A/B colour key alone, for dock pages that have no section-scoped widget. */
export function DockLapKey() {
  return <span className="flex shrink-0 items-center gap-2.5 text-app-label font-semibold">
    <span className="flex items-center gap-1" style={{ color: LAP_COLORS.a }}><span aria-hidden className="size-2 rounded-sm bg-current" />A</span>
    <span className="flex items-center gap-1" style={{ color: LAP_COLORS.b }}><span aria-hidden className="size-2 rounded-sm bg-current" />B</span>
  </span>;
}

/** Names the section under each lap's cursor once for a whole dock page, with the lap key and the time lap A gained or lost in it. */
export function DockScope({ pair, controller, segments }: { pair: ReplaySession; controller: SpectateController; segments: readonly SpectateSegment[] }) {
  const m = useMessages();
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const windows = useMemo(() => sharedWindows(pair.a.trackLengthM ?? pair.comparison.traces?.distance.at(-1) ?? pair.a.distance, segments), [pair, segments]);
  const a = useMemo(() => sharedReadings(pair.a, windows, pair.gameId), [pair.a, windows, pair.gameId]);
  const b = useMemo(() => pair.b ? sharedReadings(pair.b, windows, pair.gameId) : null, [pair.b, windows, pair.gameId]);
  const cursor = snapshot.a?.distance ?? null;
  const cursorB = snapshot.b?.distance ?? cursor;
  const index = windowIndexAt(windows, cursor === null ? null : cursor + a.origin);
  const indexB = b ? windowIndexAt(windows, cursorB === null ? null : cursorB + b.origin) : index;
  const window = windows[index];
  const sectionName = (at: number) => windows[at] ? windows[at]!.name || m.label_lap() : m.spectate_analytics_outside();
  const split = !!b && indexB !== index;
  const timeA = a.stats[index]?.time ?? null, timeB = b?.stats[index]?.time ?? null;
  const delta = split || timeA === null || timeB === null ? null : timeA - timeB;
  const neutral = delta === null || Number(Math.abs(delta).toFixed(3)) === 0;
  return <div data-dock-scope={window?.name ?? ""} className="flex h-11 min-w-0 items-center gap-3 px-3.5 text-app-detail">
    <span className="min-w-0 flex-1 truncate text-app-body font-semibold">{split ? m.spectate_stats_scope_split({ a: sectionName(index), b: sectionName(indexB) }) : sectionName(index)}</span>
    {pair.b && <DockLapKey />}
    {pair.b && (delta !== null || split) && <span className="flex shrink-0 items-baseline gap-1.5">
      <span className="text-app-label text-app-text-muted">A − B</span>
      <span data-dock-scope-delta className="text-app-body font-semibold tabular-nums" style={{ color: delta === null || neutral ? undefined : delta < 0 ? "var(--delta-gain)" : "var(--delta-loss)" }}>
        {formatSignedSeconds(delta)}
      </span>
    </span>}
  </div>;
}
