import { createFileRoute } from "@tanstack/react-router";
import { DevRaceEngineerSpeechPanel } from "@raceiq/live-engineer/ui/dev";

export const Route = createFileRoute("/dev/speech/race-engineer")({
  component: DevRaceEngineerSpeechPanel,
});
