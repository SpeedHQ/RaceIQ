import { createFileRoute } from "@tanstack/react-router";
import { StreamingPage } from "@raceiq/overlays/ui";

export const Route = createFileRoute("/overlays/streaming")({ component: StreamingPage });
