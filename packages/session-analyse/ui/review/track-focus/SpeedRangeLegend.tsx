import { m } from "@raceiq/client-platform/messages";

/* ── Legend for the ledgers' "Speed range" column ──
 * Explains the SetupRangeBar markers (min/max rose ticks, amber median
 * diamond, faint per-lap dots) so the bar is readable without hovering for
 * the tooltip. Shared by SectorLedger and SegmentLedger. */

export function SpeedRangeLegend() {
  return (
    <div className="flex items-center gap-3 flex-wrap text-app-caption text-app-text-dim">
      <span className="uppercase tracking-wider">{m.trackfocus_speed_range()}</span>
      <span className="flex items-center gap-1">
        <span className="inline-block w-[2px] h-3 bg-(--setup-range-limit) rounded-full" />
        {m.trackfocus_min()} / {m.trackfocus_max()}
      </span>
      <span className="flex items-center gap-1">
        <span className="inline-block w-2 h-2 rotate-45 bg-(--setup-range-median) rounded-[1px]" />
        {m.trackfocus_median()}
      </span>
      <span className="flex items-center gap-1">
        <span className="inline-block w-1 h-1 rounded-full bg-app-text/40" />
        {m.trackfocus_sample()}
      </span>
      <span className="flex items-center gap-1">
        <span className="inline-block w-6 h-1.5 rounded-full bg-gradient-to-r from-app-accent/0 via-app-accent to-app-accent/0" />
        {m.trackfocus_density()}
      </span>
      <span>{m.trackfocus_kmh_note()}</span>
    </div>
  );
}
