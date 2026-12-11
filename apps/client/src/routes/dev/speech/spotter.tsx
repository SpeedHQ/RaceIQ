import { createFileRoute } from "@tanstack/react-router";
import { DevSpotterSpeechPanel } from "@raceiq/live-engineer/ui/dev";

export const Route = createFileRoute("/dev/speech/spotter")({
  component: DevSpotterSpeechPanel,
});
