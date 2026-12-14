import { Navigate } from "@tanstack/react-router";
import { useOverlayHost } from "@/hooks/useOverlayHost";
import { clientReleaseFeatures } from "@/lib/release-features";
import { m } from "@/paraglide/messages";
import { OverlayHostControls } from "./OverlayHostControls";
import { OverlayLayoutEditor } from "./OverlayLayoutEditor";

export function GameOverlayPage() {
  const overlayHost = useOverlayHost();
  if (!clientReleaseFeatures.gameOverlays || overlayHost.status?.state === "unsupported") return <Navigate to="/overlays/streaming" replace />;
  return <main className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6">
    <h1 className="text-xl font-semibold">{m.nav_game_overlay()}</h1>
    {overlayHost.status && <><OverlayHostControls host={overlayHost} /><OverlayLayoutEditor /></>}
  </main>;
}
