import { useEffect, useRef } from "react";
import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { getSoundEnabled } from "@raceiq/client-platform/settings/settings-storage";
import { playBlip } from "@raceiq/client-platform/media/sound";
import { m } from "@raceiq/client-platform/messages";
import type { LiveSectorData } from "@raceiq/shared/racing/live/types";


/**
 * SectorTimes — Display-only component for server-computed sector splits.
 * All timing computation happens server-side in SectorTracker.
 */
export function SectorTimes({ sectors, compact = false }: { sectors: LiveSectorData | null; compact?: boolean }) {
  const prevSectorRef = useRef<number>(-1);
  const prevLapTimeRef = useRef<number>(0);

  // Play sounds on sector/lap transitions
  useEffect(() => {
    if (!sectors) return;

    // Sector boundary blip
    if (prevSectorRef.current >= 0 && sectors.currentSector !== prevSectorRef.current) {
      if (sectors.currentSector > prevSectorRef.current) {
        if (getSoundEnabled()) playBlip(1.5);
      } else {
        // Sector went from 2→0 = new lap
        if (getSoundEnabled()) playBlip(1.0);
      }
    }
    prevSectorRef.current = sectors.currentSector;

    // Lap completion blip
    if (sectors.lastLapTime > 0 && sectors.lastLapTime !== prevLapTimeRef.current) {
      if (prevLapTimeRef.current > 0 && getSoundEnabled()) playBlip(1.0);
      prevLapTimeRef.current = sectors.lastLapTime;
    }
  }, [sectors]);

  if (!sectors) return null;

  const translatedNames = [m.sectortimes_s1(), m.sectortimes_s2(), m.sectortimes_s3()];
  const sectorNames = Array.from({ length: sectors.sectorCount }, (_, index) => translatedNames[index] ?? `S${index + 1}`);
  return (
    <div className="border-t border-app-border/50 pt-3">
      <div
        className="grid gap-2"
        style={{
          gridTemplateColumns: `repeat(auto-fit, minmax(${compact ? 135 : 170}px, 1fr))`,
        }}
      >
        {sectorNames.map((name, i) => <SectorCell key={name} name={name} index={i} sectors={sectors} compact={compact} />)}
      </div>
    </div>
  );
}

const formatPositiveLap = (seconds: number): string => seconds > 0 ? formatLapTime(seconds) : "-";

function sectorTimeColor(current: number, best: number, isDone: boolean): string {
  if (!isDone || best <= 0) return "var(--app-text)";
  return current <= best + 0.0005 ? "var(--lap-record)" : "var(--delta-loss)";
}

function SectorCell({ name, index, sectors, compact }: { name: string; index: number; sectors: LiveSectorData; compact: boolean }) {
  const current = index === sectors.currentSector ? sectors.currentSectorTime : sectors.currentTimes[index];
  const best = sectors.bestTimes[index];
  const last = sectors.lastTimes[index];
  const isActive = index === sectors.currentSector;
  const isDone = index < sectors.currentSector && sectors.currentTimes[index] > 0;
  const showDelta = isDone && best > 0;
  const delta = showDelta ? sectors.currentTimes[index] - best : 0;
  const color = SECTOR_COLOR_VARS[index % SECTOR_COLOR_VARS.length];
  return (
    <div
      className={`rounded ${compact ? "p-2" : "p-2.5"} ${isActive ? "ring-1" : ""}`}
      style={isActive ? ({ "--tw-ring-color": color } as React.CSSProperties) : {}}
    >
      <div className={`flex items-center gap-1.5 mb-1.5 ${compact ? "flex-wrap" : ""}`}>
        <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: color }} />
        <span className="text-xs font-bold text-app-text-secondary">{name}</span>
        <span className={`text-xl font-mono font-bold tabular-nums leading-none ${compact ? "order-last w-full text-right" : "ml-auto"}`} style={{ color: sectorTimeColor(sectors.currentTimes[index], best, isDone) }}>
          {current > 0 ? formatLapTime(current) : "--:--.---"}
        </span>
        {showDelta && (
          <span className={`text-xs font-mono font-bold ${compact ? "ml-auto" : ""}`} style={{ color: delta <= 0 ? "var(--lap-record)" : "var(--delta-loss)" }}>
            {delta <= 0 ? "" : "+"}
            {delta.toFixed(3)}
          </span>
        )}
      </div>
      <div className="flex justify-between mt-1">
        <span className="text-app-caption text-app-text-muted">{m.label_last()}</span>
        <span className="text-sm font-mono font-bold text-app-text-secondary tabular-nums">{formatPositiveLap(last)}</span>
      </div>
      <div className="flex justify-between">
        <span className="text-app-caption" style={{ color: "var(--lap-record)" }}>
          {m.label_best()}
        </span>
        <span className="text-sm font-mono font-bold tabular-nums" style={{ color: "var(--lap-record)" }}>
          {formatPositiveLap(best)}
        </span>
      </div>
    </div>
  );
}
