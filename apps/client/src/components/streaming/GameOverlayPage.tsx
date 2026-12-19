import { Navigate } from "@tanstack/react-router";
import { useOverlayHost } from "@/hooks/useOverlayHost";
import { useFeatureFlag } from "@raceiq/runtime-config/feature-flags-react";
import { m } from "@/paraglide/messages";
import { OverlayHostControls } from "./OverlayHostControls";
import { OverlayLayoutEditor } from "./OverlayLayoutEditor";

export function GameOverlayPage() {
  const overlayHost = useOverlayHost();
  const gameOverlaysEnabled = useFeatureFlag("gameOverlays");
  if (!gameOverlaysEnabled || overlayHost.status?.state === "unsupported") return <Navigate to="/overlays/streaming" replace />;
  return <main className="w-full space-y-6 p-4 sm:p-6">
    <h1 className="text-xl font-semibold">{m.nav_game_overlay()}</h1>
    {overlayHost.status && <><OverlayHostControls host={overlayHost} /><OverlayLayoutEditor host={overlayHost} /></>}
  </main>;
}
