import type { ComponentProps } from "react";
import { LapTimeChart } from "@raceiq/client-ui/lap-time-chart";
import { RaceInfo } from "@raceiq/overlays/race-info";
import { RecordedLaps } from "./RecordedLaps";

interface LiveRacePanelProps extends Pick<ComponentProps<typeof RaceInfo>, "view" | "sectors" | "trackName" | "carName" | "totalLaps"> {
  sessionLaps: ComponentProps<typeof RecordedLaps>["laps"];
}

/** Race column shared by the live dashboards: race info with sectors, lap chart, and recorded laps. */
export function LiveRacePanel({ view, sectors, trackName, carName, totalLaps, sessionLaps }: LiveRacePanelProps) {
  return (
    <>
      <RaceInfo
        view={view}
        sectors={sectors}
        trackName={trackName}
        carName={carName}
        totalLaps={totalLaps}
        sessionType={typeof view.session.type === "string" ? view.session.type : undefined}
        showTrackMap={false}
        showSectors={true}
      />
      <div className="shrink-0 h-[240px]">
        <LapTimeChart sessionLaps={sessionLaps} />
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto">
        <RecordedLaps laps={sessionLaps} />
      </div>
    </>
  );
}
