import { createFileRoute } from "@tanstack/react-router";
import { DevLiveEngineerReplay } from "@raceiq/live-engineer/ui/dev";
import { AccOpponentStandings } from "@/components/acc/AccOpponentStandings";
import { AnalyseDataContent } from "@/components/analyse/AnalyseDataPanel";
import { AnalyseTrackMap } from "@/components/analyse/AnalyseTrackMap";
import { F1CarDamageSection } from "@/components/f1/F1CarDamageSection";

function EngineerReplayPage() {
  return (
    <DevLiveEngineerReplay
      AnalyseTrackMap={AnalyseTrackMap}
      AnalyseDataContent={AnalyseDataContent}
      F1CarDamageSection={F1CarDamageSection}
      AccOpponentStandings={AccOpponentStandings}
    />
  );
}

export const Route = createFileRoute("/dev/speech/engineer-replay")({
  validateSearch: (search: Record<string, unknown>) => ({
    gameId: typeof search.gameId === "string" ? search.gameId : undefined,
    sessionId: typeof search.sessionId === "number" || typeof search.sessionId === "string" ? Number(search.sessionId) : undefined,
    scenario: typeof search.scenario === "string" ? search.scenario : undefined,
  }),
  component: EngineerReplayPage,
});
