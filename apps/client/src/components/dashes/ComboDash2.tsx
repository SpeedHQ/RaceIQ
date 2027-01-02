import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { LapTimeChart, LIVE_CHART_LAPS } from "@raceiq/client-ui/lap-time-chart";
import { RecordedLaps } from "../RecordedLaps";
import { DashShell } from "./dash-shell";
import { m } from "@raceiq/client-platform/messages";

interface ComboDash2Props {
  view?: LiveTelemetryView | null;
  sessionLaps: LapMeta[];
}

export function ComboDash2({ view, sessionLaps }: ComboDash2Props) {
  const trackId = view?.identity.trackId;

  return (
    <DashShell>
      <div className="h-full w-full grid grid-rows-[3fr_2fr] gap-3 p-4">
        <div className="min-w-0 min-h-0 rounded-md border border-app-text/10 bg-app-text/[0.02] overflow-hidden [&_div:has(>h2)]:hidden [&_button]:hidden">
          <LapTimeChart lastLaps={LIVE_CHART_LAPS} sessionLaps={sessionLaps} yTicks={2} />
        </div>

        <div className="min-w-0 min-h-0 rounded-md border border-app-text/10 bg-app-text/[0.02] overflow-hidden [&_div:has(>h2)]:hidden [&_button]:hidden [&_div.w-16]:hidden [&_.uppercase.tracking-wider]:hidden">
          {trackId ? (
            <div className="h-full overflow-hidden">
              <RecordedLaps laps={sessionLaps} trackId={trackId} maxLaps={30} />
            </div>
          ) : (
            <div className="h-full flex items-center justify-center text-app-text/40 text-sm tracking-widest uppercase">{m.dash_waiting_track()}</div>
          )}
        </div>
      </div>
    </DashShell>
  );
}
