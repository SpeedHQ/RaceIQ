import { type ReactNode, useLayoutEffect, useRef } from "react";
import { LiveRaceStatus } from "@raceiq/race-strategy/ui";
import { useWidgetFeed } from "../../lib/overlay-widgets/timing-feed";
import { TIMING_PANEL, TimingWidgetFrame } from "./TimingWidgetFrame";
import { useCarName } from "@raceiq/client-platform/hooks/catalog-queries";
import { useTrackName } from "@raceiq/client-platform/hooks/track-queries";
import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { RaceInfo } from "../../race-info/RaceInfo";

type OverlayUnit = "metric" | "imperial";

export function PitWindowWidget({ unit }: { unit: OverlayUnit }) {
  const feed = useWidgetFeed(unit);
  return (
    <TimingWidgetFrame status={feed.status}>
      <div className={`${TIMING_PANEL} flex h-full w-full flex-col overflow-auto *:flex-1 [&_h3]:text-app-detail [&_h3]:font-medium [&_h3]:normal-case [&_h3]:tracking-normal [&_h3]:text-app-text-secondary [&_header]:border-0 [&_header]:px-3.5 [&_p]:rounded-none [&_p]:border-0 [&_.font-black]:font-semibold`}>
        {feed.view
          ? <LiveRaceStatus view={feed.view} pit={feed.frame?.context.pit ?? null} />
          : <p role="status" className="p-3.5 text-app-label text-app-text-muted">{m.overlays_pit_waiting_hint()}</p>}
      </div>
    </TimingWidgetFrame>
  );
}

export function RaceWidget({ unit }: { unit: OverlayUnit }) {
  const feed = useWidgetFeed(unit);
  const serverStatus = useTelemetryStore((s) => s.serverStatus);
  const view = feed.view;
  const { data: trackName } = useTrackName(view?.identity.trackId ?? serverStatus?.currentSession?.trackId);
  const { data: carName } = useCarName(view?.identity.carId);
  return (
    <TimingWidgetFrame status={feed.status}>
      <FillPanel>
        {view && (
          <RaceInfo view={view} sectors={feed.frame?.context.sectors ?? null} trackName={trackName} carName={carName} sessionType={typeof view.session.type === "string" ? view.session.type : undefined} showTrackMap={false} showSectors compactSectors />
        )}
      </FillPanel>
    </TimingWidgetFrame>
  );
}

const FIT_MIN_SCALE = 0.25;
const FIT_MAX_SCALE = 4;
const FIT_STEPS = 12;

/**
 * Panel filling its cell. Content is laid out at width `cellWidth / scale` and scaled by the largest `scale`
 * whose layout neither overflows that width nor exceeds the cell height once scaled. Both only get worse as scale grows
 * (narrower layout never gets shorter or less overflowing), so a binary search finds it even when the content re-wraps.
 */
function FillPanel({ children }: { children: ReactNode }) {
  const outerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    const fitsAt = (scale: number, availW: number, availH: number) => {
      const layoutW = availW / scale;
      inner.style.width = `${layoutW}px`;
      return inner.scrollWidth <= Math.ceil(layoutW) && inner.offsetHeight * scale <= availH;
    };
    const fit = () => {
      const availW = outer.clientWidth;
      const availH = outer.clientHeight;
      if (availW === 0 || availH === 0) return;
      let low = FIT_MIN_SCALE;
      let high = FIT_MAX_SCALE;
      for (let step = 0; step < FIT_STEPS; step++) {
        const mid = (low + high) / 2;
        if (fitsAt(mid, availW, availH)) low = mid;
        else high = mid;
      }
      inner.style.width = `${availW / low}px`;
      inner.style.transform = `scale(${low})`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(outer);
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={outerRef} className={`${TIMING_PANEL} relative h-full w-full overflow-hidden`}>
      <div ref={innerRef} className="absolute left-0 top-0 origin-top-left">
        {children}
      </div>
    </div>
  );
}
