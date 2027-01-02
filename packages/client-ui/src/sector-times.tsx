import { useEffect, useRef } from "react";
import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { getSoundEnabled } from "@raceiq/client-platform/settings/settings-storage";
import { playBlip } from "@raceiq/client-platform/media/sound";
import { m } from "@raceiq/client-platform/messages";
import type { LiveSectorData } from "@raceiq/shared/racing/live/types";


/** Mount once per window. A window that is not the owner keeps following the sectors, so it can take over at any time. */
export function useSectorSounds(sectors: LiveSectorData | null, isOwner: boolean) {
  const prevSectorRef = useRef<number>(-1);
  const prevLapTimeRef = useRef<number>(0);

  // Play sounds on sector/lap transitions
  useEffect(() => {
    if (!sectors) return;
    const isAudible = isOwner && getSoundEnabled();

    // Sector boundary blip
    if (prevSectorRef.current >= 0 && sectors.currentSector !== prevSectorRef.current) {
      if (sectors.currentSector > prevSectorRef.current) {
        if (isAudible) playBlip(1.5);
      } else {
        // Sector went from 2→0 = new lap
        if (isAudible) playBlip(1.0);
      }
    }
    prevSectorRef.current = sectors.currentSector;

    // Lap completion blip
    if (sectors.lastLapTime > 0 && sectors.lastLapTime !== prevLapTimeRef.current) {
      if (prevLapTimeRef.current > 0 && isAudible) playBlip(1.0);
      prevLapTimeRef.current = sectors.lastLapTime;
    }
  }, [sectors, isOwner]);
}

export function sectorNames(count: number): string[] {
  const translated = [m.sectortimes_s1(), m.sectortimes_s2(), m.sectortimes_s3()];
  return Array.from({ length: count }, (_, index) => translated[index] ?? `S${index + 1}`);
}

export function sectorSplit(sectors: LiveSectorData, index: number) {
  const best = sectors.bestTimes[index];
  const isActive = index === sectors.currentSector;
  const isDone = index < sectors.currentSector && sectors.currentTimes[index] > 0;
  const delta = isDone && best > 0 ? sectors.currentTimes[index] - best : undefined;
  return {
    current: isActive ? sectors.currentSectorTime : sectors.currentTimes[index],
    last: sectors.lastTimes[index],
    best,
    isActive,
    delta,
    deltaText: delta === undefined ? "" : `${delta <= 0 ? "" : "+"}${delta.toFixed(3)}`,
    deltaColor: delta !== undefined && delta <= 0 ? "var(--lap-record)" : "var(--delta-loss)",
    timeColor: sectorTimeColor(sectors.currentTimes[index], best, isDone),
    color: SECTOR_COLOR_VARS[index % SECTOR_COLOR_VARS.length],
  };
}

/**
 * SectorTimes — Display-only component for server-computed sector splits.
 * All timing computation happens server-side in SectorTracker.
 */
export function SectorTimes({ sectors, compact = false }: { sectors: LiveSectorData | null; compact?: boolean }) {
  if (!sectors) return null;

  return (
    <div className="border-t border-app-border/50 pt-3">
      <div
        className="grid gap-2"
        style={{
          gridTemplateColumns: `repeat(auto-fit, minmax(${compact ? 135 : 170}px, 1fr))`,
        }}
      >
        {sectorNames(sectors.sectorCount).map((name, i) => <SectorCell key={name} name={name} index={i} sectors={sectors} compact={compact} />)}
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
  const { current, last, best, isActive, delta, deltaText, deltaColor, timeColor, color } = sectorSplit(sectors, index);
  return (
    <div
      className={`rounded ${compact ? "p-2" : "p-2.5"} ${isActive ? "ring-1" : ""}`}
      style={isActive ? ({ "--tw-ring-color": color } as React.CSSProperties) : {}}
    >
      <div className={`flex items-center gap-1.5 mb-1.5 ${compact ? "flex-wrap" : ""}`}>
        <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: color }} />
        <span className="text-xs font-bold text-app-text-secondary">{name}</span>
        <span className={`text-xl font-mono font-bold tabular-nums leading-none ${compact ? "order-last w-full text-right" : "ml-auto"}`} style={{ color: timeColor }}>
          {current > 0 ? formatLapTime(current) : "--:--.---"}
        </span>
        {delta !== undefined && (
          <span className={`text-xs font-mono font-bold ${compact ? "ml-auto" : ""}`} style={{ color: deltaColor }}>
            {deltaText}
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
