import { useEffect, useMemo, useState } from "react";
import { advanceSegmentNav, initialSegmentNav, projectSegments, segmentWindow, segmentWindowSize, SEGMENT_WINDOW_SIZE, type SegmentCard, type SegmentTone, type SegmentsProjection } from "../../lib/overlay-widgets/segments";
import { formatSegmentDelta, formatSegmentTime } from "../../lib/overlay-widgets/input-markers";
import type { WidgetStatus } from "../../lib/overlay-widgets/timing-common";
import { useWidgetFeed } from "../../lib/overlay-widgets/timing-feed";
import { TIMING_PANEL, TimingWidgetFrame } from "./TimingWidgetFrame";
import { m } from "@raceiq/client-platform/messages";

const TONE_TEXT: Record<SegmentTone, string> = { faster: "text-status-success", slower: "text-status-danger", even: "text-app-text", none: "text-app-text-muted" };
const MIN_CARD_WIDTH_PX = 96;

function cardLabel(card: SegmentCard): string {
  if (card.name) return card.name;
  if (card.number !== undefined) return m.overlays_segments_turn_label({ number: card.number });
  return m.overlays_segments_fallback_label({ index: card.index + 1 });
}

function SegmentCardView({ card, slot, offset, widthPercent }: { card: SegmentCard; slot: number; offset: number; widthPercent: number }) {
  const active = card.state === "active";
  const showsLastPass = offset < 0 && card.state === "upcoming" && card.lastTimeS !== undefined;
  const timeS = showsLastPass ? card.lastTimeS : card.timeS;
  const deltaS = showsLastPass ? card.lastDeltaS : card.deltaS;
  const tone = showsLastPass ? card.lastTone : card.tone;
  const previousLapS = showsLastPass ? card.lastReferenceS : card.state === "upcoming" ? undefined : card.referenceS;
  return (
    <li
      data-testid="segment-card"
      data-state={card.state}
      data-tone={tone}
      data-offset={offset}
      aria-current={active ? "step" : undefined}
      className="absolute inset-y-0 box-border p-1 transition-transform duration-500 ease-out"
      style={{ left: `${100 - widthPercent}%`, width: `${widthPercent}%`, transform: `translateX(${offset * 100}%)` }}
      data-slot={slot}
    >
      <div className={`flex h-full flex-col justify-between border-t-2 px-2 py-1 ${active ? "border-app-accent bg-app-selected" : "border-app-card-raised bg-app-card-raised"}`}>
        <div className={`truncate text-app-label ${active ? "font-medium text-app-text" : "text-app-text-muted"}`}>{cardLabel(card)}</div>
        <div className={`text-sm font-semibold tabular-nums ${card.state === "upcoming" && !showsLastPass ? "text-app-text-muted" : "text-app-text"}`}>
          {timeS === undefined ? "–" : formatSegmentTime(timeS)}
        </div>
        <div className={`text-sm font-semibold tabular-nums ${TONE_TEXT[tone]}`}>{deltaS === undefined ? "–" : formatSegmentDelta(deltaS)}</div>
        <div data-testid="segment-previous-lap" className="truncate text-app-label tabular-nums text-app-text-muted">
          {m.streaming_last_lap()} {previousLapS === undefined ? "–" : formatSegmentTime(previousLapS)}
        </div>
      </div>
    </li>
  );
}

function SegmentsCarousel({ cards, activeIndex }: { cards: SegmentCard[]; activeIndex: number | null }) {
  const index = activeIndex ?? 0;
  const [nav, setNav] = useState(() => initialSegmentNav(cards.length, index));
  const next = advanceSegmentNav(nav, cards.length, index);
  if (next !== nav) setNav(next);
  const [section, setSection] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState(SEGMENT_WINDOW_SIZE);
  useEffect(() => {
    if (!section) return;
    const observer = new ResizeObserver(([entry]) => setSize(segmentWindowSize(entry.contentRect.width, MIN_CARD_WIDTH_PX)));
    observer.observe(section);
    return () => observer.disconnect();
  }, [section]);
  const widthPercent = 100 / Math.min(size, cards.length);
  const slots = segmentWindow(cards.length, next.position, size);
  return (
    <section ref={setSection} className={`${TIMING_PANEL} relative h-full w-full overflow-hidden`} aria-label={m.overlays_segments_title()}>
      <ul className="absolute inset-x-2.5 inset-y-1.5 m-0 list-none overflow-hidden p-0" data-testid="segments-carousel">
        {slots.map(({ slot, index: cardIndex, offset }) => <SegmentCardView key={slot} card={cards[cardIndex]} slot={slot} offset={offset} widthPercent={widthPercent} />)}
      </ul>
    </section>
  );
}

export function SegmentsWidget({ unit }: { unit: "metric" | "imperial" }) {
  const feed = useWidgetFeed(unit);
  const projection = useMemo<SegmentsProjection | undefined>(() => feed.frame ? projectSegments(feed.frame) : undefined, [feed.frame]);
  const status: WidgetStatus = feed.status !== "live" ? feed.status : projection?.state ?? "waiting";
  return (
    <TimingWidgetFrame status={status}>
      {projection?.state === "live" && <SegmentsCarousel cards={projection.cards} activeIndex={projection.activeIndex} />}
    </TimingWidgetFrame>
  );
}
