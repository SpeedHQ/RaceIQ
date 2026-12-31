import { Navigate } from "@tanstack/react-router";
import { useOverlayHost } from "../hooks/useOverlayHost";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { OverlayHostControls } from "./OverlayHostControls";
import { OverlayLayoutEditor } from "./OverlayLayoutEditor";
import { m } from "@raceiq/client-platform/messages";

const RELEASE_PAGE_URL = "https://github.com/SpeedHQ/RaceIQ/releases/latest";

function DesktopRequiredNotice() {
  return <section className="max-w-xl space-y-2">
    <h2 className="text-sm font-semibold text-app-text">{m.overlays_desktop_required_title()}</h2>
    <p className="text-sm text-app-text-secondary">{m.overlays_desktop_required_body()}</p>
    <a className="inline-block text-sm text-app-accent underline underline-offset-2" href={RELEASE_PAGE_URL} target="_blank" rel="noreferrer">{m.overlays_desktop_required_download()}</a>
  </section>;
}

export function GameOverlayPage() {
  const overlayHost = useOverlayHost();
  const gameOverlaysEnabled = useFeatureFlag("gameOverlays");
  const desktopRequired = overlayHost.status?.state === "unsupported";
  if (!gameOverlaysEnabled) return <Navigate to="/overlays/streaming" replace />;
  return <main className="w-full space-y-6 p-4 sm:p-6">
    <h1 className="text-xl font-semibold">{m.nav_game_overlay()}</h1>
    {desktopRequired && <DesktopRequiredNotice />}
    {overlayHost.status && !desktopRequired && <><OverlayHostControls host={overlayHost} /><OverlayLayoutEditor host={overlayHost} /></>}
  </main>;
}
