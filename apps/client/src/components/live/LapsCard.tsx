import { memo } from "react";
import { LapTimeChart, LIVE_CHART_LAPS } from "@raceiq/client-ui/lap-time-chart";
import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { RecordedLaps } from "../RecordedLaps";

export const LapsCard = memo(function LapsCard() {
  const sessionLaps = useTelemetryStore((state) => state.sessionLaps);
  return (
    <section data-area="laps" data-live-dashboard-race className="rounded-app-card bg-app-card px-[22px] py-[18px]">
      <div className="live-laps flex h-full flex-col gap-3">
        <h2 className="sr-only">{m.laptime_title()}</h2>
        <div className="h-[max(200px,38cqh)] shrink-0"><LapTimeChart lastLaps={LIVE_CHART_LAPS} sessionLaps={sessionLaps} bare /></div>
        {sessionLaps.length > 0 && <div tabIndex={0} role="region" aria-label={m.laps_recorded_title()} className="min-h-0 flex-1 overflow-auto [scrollbar-width:thin] focus-visible:outline-2 focus-visible:outline-app-accent">
          <RecordedLaps laps={sessionLaps} maxLaps={sessionLaps.length} bare />
        </div>}
      </div>
    </section>
  );
});
