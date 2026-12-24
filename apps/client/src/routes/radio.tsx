import { createFileRoute } from "@tanstack/react-router";

/** Bare host page for the desktop radio window; `RadioShell` in the root route owns playback. */
export const Route = createFileRoute("/radio")({
  component: () => null,
});
