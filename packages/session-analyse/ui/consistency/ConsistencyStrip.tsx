import type { CornerLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { m } from "@raceiq/client-platform/messages";
import { useEffect, useRef } from "react";
import { CARD_CLASS } from "../debrief/shared";
import { gapColor, gapText } from "./gap-text";

/** One button per corner with its gap; scrolls sideways inside itself when the corners do not fit. */
export function ConsistencyStrip({ corners, selected, onSelect }: { corners: readonly CornerLoss[]; selected: number; onSelect: (corner: number) => void }) {
  const strip = useRef<HTMLElement>(null);
  // scrollIntoView would also scroll the page.
  useEffect(() => {
    const box = strip.current?.getBoundingClientRect();
    const button = strip.current?.querySelector('[aria-pressed="true"]')?.getBoundingClientRect();
    if (!strip.current || !box || !button || (button.left >= box.left && button.right <= box.right)) return;
    strip.current.scrollLeft += button.left - box.left - (box.width - button.width) / 2;
  }, [selected]);
  return (
    <section ref={strip} aria-label={m.time_loss_corners()} className={`${CARD_CLASS} flex gap-1 overflow-x-auto p-1.5`}>
      {corners.map(({ index, label, lossS }) => (
        <button key={index} type="button" data-testid="consistency-corner" title={label} aria-pressed={index === selected} onClick={() => onSelect(index)}
          className="flex min-h-14 min-w-18 flex-1 cursor-pointer flex-col items-center justify-center rounded-2xl px-1 hover:bg-app-card-raised focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent aria-pressed:bg-app-selected">
          <span className="max-w-full truncate text-app-detail text-app-text-secondary">{label}</span>
          <span className="text-app-heading font-semibold tabular-nums" style={{ color: gapColor(lossS) }}>{gapText(lossS)}</span>
        </button>
      ))}
    </section>
  );
}
