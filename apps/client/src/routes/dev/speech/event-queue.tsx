import { createFileRoute } from "@tanstack/react-router";
import { DevEventQueuePanel } from "@raceiq/live-engineer/ui/dev";

export const Route = createFileRoute("/dev/speech/event-queue")({
  component: DevEventQueuePanel,
});
