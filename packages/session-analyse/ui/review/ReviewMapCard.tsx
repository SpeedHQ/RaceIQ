import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import type { ReactNode } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { CardTitle, ReviewCard } from "./ReviewCard";

export interface SectorFigure {
  value: string;
  color?: string;
  note?: string;
}

interface ReviewMapCardProps {
  title: string;
  aside: ReactNode;
  sectors: SectorFigure[];
  selectedSector: number | null;
  onSelectSector: (sector: number | null) => void;
  /** The track drawing. It is square and takes the largest square that fits. */
  children: ReactNode;
}

export function SectorName({ index }: { index: number }) {
  return (
    <span className="inline-flex items-center gap-2 text-app-detail text-app-text-muted">
      <span aria-hidden="true" className="h-1 w-5 rounded" style={{ background: SECTOR_COLOR_VARS[index % SECTOR_COLOR_VARS.length] }} />
      S{index + 1}
    </span>
  );
}

export function ReviewMapCard({ title, aside, sectors, selectedSector, onSelectSector, children }: ReviewMapCardProps) {
  return (
    <ReviewCard label={title} className="@min-[1000px]/workspace:min-h-0 @min-[1000px]/workspace:flex-1">
      <CardTitle aside={aside}>{title}</CardTitle>
      <div className="[container-type:size] grid h-[340px] place-items-center @min-[1000px]/workspace:h-auto @min-[1000px]/workspace:min-h-0 @min-[1000px]/workspace:flex-1">
        <div className="w-[min(100cqw,100cqh)] [&>div]:max-w-none">{children}</div>
      </div>
      <div role="group" aria-label={m.review_sectors()} className="grid shrink-0 auto-cols-fr grid-flow-col gap-2">
        {sectors.map((sector, index) => (
          <Button key={index} variant="app-ghost" aria-pressed={selectedSector === index} onClick={() => onSelectSector(selectedSector === index ? null : index)}
            className="grid h-auto min-w-0 justify-items-start gap-1.5 !rounded-2xl bg-app-card-raised px-3 py-2 text-left hover:bg-app-selected aria-pressed:bg-app-selected focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent">
            <SectorName index={index} />
            <span className="max-w-full text-xl leading-none text-app-text" style={{ color: sector.color }}><DotNumber value={sector.value} /></span>
            {sector.note && <span className="max-w-full text-app-label leading-tight whitespace-normal text-app-text-muted">{sector.note}</span>}
          </Button>
        ))}
      </div>
    </ReviewCard>
  );
}
