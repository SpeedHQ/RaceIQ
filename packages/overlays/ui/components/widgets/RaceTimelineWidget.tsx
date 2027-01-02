import { m } from "@raceiq/client-platform/messages";
import { RaceTimelineCard } from "@raceiq/race-strategy/ui";
import type { OverlayUnit } from "../../../contracts/layout";
import { useWidgetFeed } from "../../lib/overlay-widgets/timing-feed";
import { TimingWidgetFrame } from "./TimingWidgetFrame";

export function RaceTimelineWidget({ unit }: { unit: OverlayUnit }) {
  const feed = useWidgetFeed(unit);
  return (
    <TimingWidgetFrame status={feed.status}>
      <div className="h-full w-full min-w-[768px] [container:workspace/size]">
        {feed.view
          ? <RaceTimelineCard view={feed.view} pit={feed.frame?.context.pit ?? null} flush />
          : <p role="status" className="p-3 text-app-caption text-app-text-muted">{m.overlays_pit_waiting_hint()}</p>}
      </div>
    </TimingWidgetFrame>
  );
}
