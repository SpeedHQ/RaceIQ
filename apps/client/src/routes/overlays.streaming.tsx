import { createFileRoute } from "@tanstack/react-router";
import { StreamingPage } from "@/components/streaming/StreamingPage";

export const Route = createFileRoute("/overlays/streaming")({ component: StreamingPage });
