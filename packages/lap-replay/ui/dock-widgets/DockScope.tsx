import { useMemo, useSyncExternalStore } from "react";
import { useMessages } from "../host";
import type { ReplaySession, SpectateController, SpectateSegment } from "../../contracts/spectate";
import { windowIndexAt } from "../spectate-analytics";
import { LAP_COLORS } from "./charts";
import { sharedReadings, sharedWindows } from "./readings";

/** Names the section under lap A's cursor once for a whole dock page, with the lap key and the time lap A gained or lost in it. */
export function DockScope({ pair, controller, segments }: { pair: ReplaySession; controller: SpectateController; segments: readonly SpectateSegment[] }) {
  const m = useMessages();
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const windows = useMemo(() => sharedWindows(pair.a.trackLengthM ?? pair.comparison.traces?.distance.at(-1) ?? pair.a.distance, segments), [pair, segments]);
  const a = useMemo(() => sharedReadings(pair.a, windows, pair.gameId), [pair.a, windows, pair.gameId]);
  const b = useMemo(() => pair.b ? sharedReadings(pair.b, windows, pair.gameId) : null, [pair.b, windows, pair.gameId]);
  const cursor = snapshot.a?.distance ?? null;
  const index = windowIndexAt(windows, cursor === null ? null : cursor + a.origin);
  const window = windows[index];
  const timeA = a.stats[index]?.time ?? null, timeB = b?.stats[index]?.time ?? null;
  const delta = timeA === null || timeB === null ? null : Math.round((timeA - timeB) * 1000) / 1000;
  return <div data-dock-scope={window?.name ?? ""} className="flex h-11 min-w-0 items-center gap-3 px-3.5 text-app-detail">
    <span className="min-w-0 flex-1 truncate text-app-body font-semibold">{!window ? m.spectate_analytics_outside() : window.name || m.label_lap()}</span>
    {pair.b && <span className="flex shrink-0 items-center gap-2.5 text-app-label font-semibold">
      <span className="flex items-center gap-1" style={{ color: LAP_COLORS.a }}><span aria-hidden className="size-2 rounded-sm bg-current" />A</span>
      <span className="flex items-center gap-1" style={{ color: LAP_COLORS.b }}><span aria-hidden className="size-2 rounded-sm bg-current" />B</span>
    </span>}
    {delta !== null && <span className="flex shrink-0 items-baseline gap-1.5">
      <span className="text-app-label text-app-text-muted">A − B</span>
      <span data-dock-scope-delta className="text-app-body font-semibold tabular-nums" style={{ color: delta === 0 ? undefined : delta < 0 ? "var(--delta-gain)" : "var(--delta-loss)" }}>
        {delta > 0 ? "+" : delta < 0 ? "−" : ""}{Math.abs(delta).toFixed(3)} s
      </span>
    </span>}
  </div>;
}
