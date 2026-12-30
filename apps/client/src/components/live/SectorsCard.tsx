import type { CSSProperties } from "react";
import { sectorNames, sectorSplit, useSectorSounds } from "@raceiq/client-ui/sector-times";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import type { LiveSectorData } from "@raceiq/shared/racing/live/types";

const DEFAULT_SECTOR_COUNT = 3;

const splitTime = (seconds: number | undefined): string => formatLapTime(seconds ?? 0);

const undrivenSplit = (index: number) => ({
  color: SECTOR_COLOR_VARS[index % SECTOR_COLOR_VARS.length], isActive: false, current: 0, last: 0, best: 0, deltaText: "", deltaColor: undefined, timeColor: undefined,
});

function Sector({ name, index, sectors }: { name: string; index: number; sectors: LiveSectorData | null }) {
  const { color, isActive, current, last, best, deltaText, deltaColor, timeColor } = sectors ? sectorSplit(sectors, index) : undrivenSplit(index);
  return (
    <div
      data-active={isActive || undefined}
      className="flex min-w-24 flex-1 flex-col justify-center gap-[0.4em] rounded-xl px-3 leading-tight data-active:ring-1 @max-[767px]/workspace:px-1"
      style={{ "--tw-ring-color": color } as CSSProperties}
    >
      <h3 className="flex items-center gap-2 font-semibold whitespace-nowrap">
        <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
        {name}
        <span className="ml-auto tabular-nums" style={{ color: deltaColor }}>{deltaText}</span>
      </h3>
      <p className="live-sector-time leading-none font-semibold whitespace-nowrap tabular-nums" style={{ color: timeColor }}>{splitTime(current)}</p>
      <dl className="grid gap-0.5 tabular-nums @max-[767px]/workspace:text-app-label [&>div]:flex [&>div]:justify-between [&>div]:gap-1">
        <div><dt className="text-app-text-secondary">{m.label_last()}</dt><dd className="font-semibold">{splitTime(last)}</dd></div>
        <div className="text-(--lap-record)"><dt>{m.label_best()}</dt><dd className="font-semibold">{splitTime(best)}</dd></div>
      </dl>
    </div>
  );
}

export function SectorsCard({ sectors }: { sectors: LiveSectorData | null }) {
  useSectorSounds(sectors);
  const count = sectors?.sectorCount || DEFAULT_SECTOR_COUNT;
  return (
    <section data-area="sectors" aria-label={m.live_sectors()} className="rounded-app-card bg-app-card px-[22px] py-[18px] @max-[767px]/workspace:px-3">
      <div className="live-sectors h-full" style={{ "--live-sector-count": count } as CSSProperties}>
        <div className="flex h-full gap-3 overflow-x-auto p-px @max-[767px]/workspace:gap-1">
          {sectorNames(count).map((name, index) => <Sector key={name} name={name} index={index} sectors={sectors} />)}
        </div>
      </div>
    </section>
  );
}
