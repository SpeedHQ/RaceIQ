import { ExperimentWidgetOffer } from "@raceiq/overlays/ui";
import { SparseSplitMigration } from "../components/SparseSplitMigration";
import { useCallback, useEffect, useLayoutEffect, useState, type ComponentProps } from "react";
import { getAllGames } from "@raceiq/shared/games/registry"
import { QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, ErrorComponent, Link, Outlet, useRouter } from "@tanstack/react-router";
import { Menu } from "lucide-react";
import { RecordingLayoutMigration } from "@raceiq/settings/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import { FeatureHostsProvider } from "../features/feature-hosts";
import { DashboardAuthUnavailable, loadDashboardAuth, navigationAuth, refreshDashboardAuth } from "@raceiq/client-platform/rpc/dashboard-auth";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { applyLocale } from "@raceiq/client-platform/format/locale";
import { m } from "@raceiq/client-platform/messages";
import { getLocale, isLocale } from "@raceiq/client-platform/runtime";
import { loadGameData } from "../lib/game-data";
import { redirectForAuth } from "../lib/auth-redirect";
import { useRenderedPathname } from "../lib/rendered-pathname";
import { AppSidebar } from "../components/AppSidebar";
import { ResponsiveWorkspace } from "../components/ResponsiveWorkspace";
import { LapReprocessProgress } from "../components/LapReprocessProgress";
import { BackgroundProcessingNotice } from "../components/BackgroundProcessingNotice";
import { UpdateCard } from "../components/UpdateCard";
import { toggleUpdateCard, UpdateTile } from "../components/UpdateTile";
import { WhatsNew } from "../components/WhatsNewDialog";
import { Button } from "@raceiq/client-ui/button";
import { ClassificationMigrationDock } from "@raceiq/sessions-page/ui";
import { useLocalStorage } from "@raceiq/client-platform/hooks/useLocalStorage";
import { useWebSocket } from "../hooks/useWebSocket";
import { queryClient } from "@raceiq/client-platform/query/queryClient";
import { useSectorSounds } from "@raceiq/client-ui/sector-times";
import { telemetryStore, useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { updateStore, useUpdate, useUpdateCardOpen } from "@raceiq/client-platform/stores/update";
import { EngineerVoiceProvider, RadioAudio, useLiveEngineerVoicePackMutation, useLiveEngineerVoicePackStatus } from "@raceiq/live-engineer/ui";
import { isRadioEnabledForAnyGame } from "@raceiq/shared/racing/radio-callouts";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { gameIdForPathname } from "@raceiq/client-platform/routes/game-routes";
import { uiStore, useUiStore } from "@raceiq/client-platform/stores/ui";
import { GameRouteProvider, gameStore, usesStoreGameContext, useGameStore } from "@raceiq/client-platform/stores/game";

function useLocaleFromSettings(settingsLoaded: boolean, settingsLanguage: string | undefined) {
  useEffect(() => {
    if (!settingsLoaded || !settingsLanguage || !isLocale(settingsLanguage)) return;
    if (getLocale() !== settingsLanguage) applyLocale(settingsLanguage);
  }, [settingsLoaded, settingsLanguage]);
}

function OverlayShell() {
  useWebSocket({ latestFrameOnly: true });
  const { displaySettings, settingsLoaded } = useSettings();
  useLocaleFromSettings(settingsLoaded, displaySettings.language);

  useLayoutEffect(() => {
    document.documentElement.classList.add("overlay-source");
    return () => document.documentElement.classList.remove("overlay-source");
  }, []);

  return <Outlet />;
}

function isOverlayPath(pathname: string) {
  return pathname === "/overlay" || pathname === "/overlay/";
}

function isAuthPath(pathname: string) {
  return pathname === "/login" || pathname === "/onboarding";
}

/** Outside the pages of one game, any game's cars and tracks can be shown. */
async function loadGameDataForPath(pathname: string) {
  const gameId = gameIdForPathname(pathname);
  await loadGameData(gameId ? [gameId] : getAllGames().map((game) => game.id));
}

let _gamePrefixes: string[] | null = null;
function getGamePrefixes() {
  if (_gamePrefixes === null) {
    _gamePrefixes = getAllGames().map((g) => `/${g.routePrefix}`);
  }
  return _gamePrefixes;
}

function consumeUpdateParam(): boolean {
  const params = new URLSearchParams(window.location.search);
  if (!params.has("update")) return false;
  params.delete("update");
  const clean = params.toString();
  window.history.replaceState({}, "", window.location.pathname + (clean ? `?${clean}` : ""));
  return true;
}

function MobileNavDrawer({ sidebarProps, onClose }: { sidebarProps: ShellSidebarProps; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex justify-end @3xl/shell:hidden">
      <Button type="button" aria-label={m.nav_close_navigation()} onClick={onClose} className="absolute inset-0 bg-app-bg/60" />
      <div className="relative h-full">
        <AppSidebar {...sidebarProps} mobile onClose={onClose} />
      </div>
    </div>
  );
}

type ShellSidebarProps = Omit<ComponentProps<typeof AppSidebar>, "mobile">;

function useGameFromRoute(pathname: string, routeGameId: GameId | null) {
  useLayoutEffect(() => {
    if (!(routeGameId === null && usesStoreGameContext(pathname))) {
      gameStore.actions.setGameId(routeGameId);
    }
  }, [pathname, routeGameId]);
}

function useCloseMobileNavOnRoute(pathname: string, close: () => void) {
  useEffect(() => {
    const onGameRoot = getGamePrefixes().some((prefix) => pathname === prefix || pathname === `${prefix}/`);
    if (!onGameRoot) close();
  }, [pathname, close]);
}

/** The wizard runs on its own page: signing in with Discord leaves the app and must come back to the same step. */
function useOnboardingRoute(open: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!open) return;
    void router.navigate({ to: "/onboarding", search: { welcome: true, step: "welcome", redirect: router.state.location.href } });
    uiStore.actions.closeOnboarding();
  }, [open, router]);
}

function RecordingErrorToasts({ liveCaptureError, opponentRecordingError }: { liveCaptureError: string | null; opponentRecordingError: string | null }) {
  return (
    <>
      {liveCaptureError && <div role="alert" className="fixed bottom-4 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-start gap-3 border border-status-danger/40 bg-app-surface px-4 py-3 text-sm text-app-danger">
        <p className="min-w-0 whitespace-pre-wrap break-words">{liveCaptureError}</p>
        <Button type="button" variant="app-ghost" size="app-sm" aria-label={m.recording_failure_dismiss()} onClick={() => telemetryStore.actions.setLiveCaptureError(null)} className="shrink-0">{m.opponent_recording_dismiss()}</Button>
      </div>}
      {opponentRecordingError && <div role="alert" className="fixed bottom-20 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-start gap-3 border border-status-warning/40 bg-app-surface px-4 py-3 text-sm text-app-text">
        <p className="min-w-0 whitespace-pre-wrap break-words">{m.opponent_recording_failed({ error: opponentRecordingError })}</p>
        <Button type="button" variant="app-ghost" size="app-sm" aria-label={m.opponent_recording_dismiss()} onClick={() => telemetryStore.actions.setOpponentRecordingError(null)} className="shrink-0">{m.opponent_recording_dismiss()}</Button>
      </div>}
    </>
  );
}

function AppShell() {
  const [layoutMigrationPrecedence, setLayoutMigrationPrecedence] = useState(false);
  const [sparseMigrationVisible, setSparseMigrationVisible] = useState(false);
  const [classificationMigrationVisible, setClassificationMigrationVisible] = useState(false);
  const { displaySettings, settingsLoaded } = useSettings();

  // Bootstrap the Paraglide UI locale from the server-persisted `language`
  // setting (the source of truth — the AI needs it server-side anyway). No
  // reload here: this only runs when the stored language differs from the
  // runtime locale (first load / cross-device), and the picker itself reloads.
  useLocaleFromSettings(settingsLoaded, displaySettings.language);
  const uiLocale = useUiStore((s) => s.uiLocale);

  const connected = useTelemetryStore((s) => s.connected);
  const packetsPerSec = useTelemetryStore((s) => s.serverStatus?.telemetryPps ?? 0);
  const isRaceOn = useTelemetryStore((s) => s.isRaceOn);
  const liveSpotterEngineer = useFeatureFlag("liveSpotterEngineer");
  // The desktop app plays radio audio itself, so its window must stay silent.
  const desktopHost = displaySettings.launchOnLoginOwner === "desktop";
  const radioEnabled = liveSpotterEngineer && isRadioEnabledForAnyGame(displaySettings);
  const packageStatus = useLiveEngineerVoicePackStatus(radioEnabled);
  const [dismissedPackageRevision, setDismissedPackageRevision] = useLocalStorage<string | null>("raceiq-dismissed-live-engineer-package", null);
  const offeredRevision = packageStatus.data?.latestVersion ?? null;
  const showPackageUpdate = radioEnabled && packageStatus.data?.updateAvailable === true && offeredRevision !== null && dismissedPackageRevision !== offeredRevision;
  const packageInstall = useLiveEngineerVoicePackMutation("install");
  const liveCaptureError = useTelemetryStore((s) => s.liveCaptureError);
  const opponentRecordingError = useTelemetryStore((s) => s.opponentRecordingError);
  const onboardingOpen = useUiStore((s) => s.onboardingOpen);
  useOnboardingRoute(onboardingOpen);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const closeMobileNav = useCallback(() => setMobileNavOpen(false), []);
  const pathname = useRenderedPathname();
  const onSettingsPage = pathname === "/settings" || pathname.startsWith("/settings/");
  const update = useUpdate();
  const promptsBlocked = onboardingOpen || layoutMigrationPrecedence || sparseMigrationVisible || classificationMigrationVisible;
  const noticesAllowed = !promptsBlocked && !onSettingsPage;
  const updateCardOpen = useUpdateCardOpen(update, !noticesAllowed);
  const updateTile = update && update.stage !== "managed" ? { view: update, open: updateCardOpen } : null;
  useEffect(() => {
    if (consumeUpdateParam()) updateStore.actions.open(false);
  }, []);
  useGameFromRoute(pathname, gameIdForPathname(pathname));
  const hiddenGames: string[] = displaySettings.hiddenGames ?? [];

  // Close mobile drawer on route change, but keep it open when the user
  // lands on a bare game root (e.g. /fm23) so they can pick a feature next.
  useCloseMobileNavOnRoute(pathname, closeMobileNav);
  const sidebarProps: ShellSidebarProps = {
    connected,
    forzaReceiving: isRaceOn,
    hiddenGames,
    packetsPerSec,
  };

  // Phone HUD dashboards (/overlays/combo-1 etc.) render without the app shell.
  const isHudDashboard = pathname.startsWith("/overlays/combo-");

  if (!settingsLoaded) {
    return <div className="h-screen bg-app-bg" />;
  }

  if (isHudDashboard) {
    return (
      <div className="h-screen bg-app-bg text-app-text">
        <ResponsiveWorkspace className="overflow-hidden">
          <Outlet key={uiLocale} />
        </ResponsiveWorkspace>
        <LapReprocessProgress />
        {settingsLoaded && !desktopHost && <RadioAudio />}
      </div>
    );
  }

  return (
    <>
      <div className="@container/shell flex h-screen min-h-0 bg-app-bg text-app-text">
        <aside className="relative z-[45] hidden h-full shrink-0 @3xl/shell:block">
          <AppSidebar {...sidebarProps} update={updateTile} mobile={false} />
        </aside>

        <div className="flex min-w-0 min-h-0 flex-1 flex-col">
          <header className="flex min-h-14 items-center justify-between border-b border-app-border px-3 @3xl/shell:hidden">
            <Link to="/" className="text-sm font-semibold text-app-text transition-colors hover:text-app-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-app-accent">
              RaceIQ
            </Link>
            <div className="flex items-center gap-1">
              {updateTile && <UpdateTile compact update={updateTile.view} open={updateTile.open} onToggle={() => toggleUpdateCard(updateTile.view, updateTile.open)} />}
              <Button type="button" onClick={() => setMobileNavOpen(true)} className="p-3 text-app-text-secondary hover:text-app-text" aria-label={m.nav_open_navigation()}>
                <Menu className="size-6" />
              </Button>
            </div>
          </header>
          <ExperimentWidgetOffer />
          <main className="min-h-0 min-w-0 flex-1 overflow-hidden">
            <ResponsiveWorkspace>
              <Outlet key={uiLocale} />
            </ResponsiveWorkspace>
          </main>
        </div>

        {mobileNavOpen && <MobileNavDrawer sidebarProps={sidebarProps} onClose={closeMobileNav} />}

        {showPackageUpdate && noticesAllowed && (
          <div role="status" style={{ bottom: "calc(1rem + var(--radio-dock-clearance, 0px) + var(--update-card-clearance, 0px))" }} className="fixed right-4 z-40 flex w-96 max-w-[calc(100vw-2rem)] flex-col items-start gap-3 rounded-lg border border-app-border bg-app-surface p-4 shadow-lg">
            <p className="text-sm text-app-text">{m.live_engineer_package_update_prompt({ version: offeredRevision })}</p>
            {packageInstall.error && <p role="alert" className="text-sm text-status-danger">{m.live_engineer_package_error()}</p>}
            <div className="flex gap-2">
              <Button size="sm" disabled={packageInstall.isPending || packageStatus.data?.installing} onClick={() => packageInstall.mutate()}>{packageInstall.isPending ? m.live_engineer_package_installing() : m.live_engineer_package_update()}</Button>
              <Button size="sm" variant="outline" disabled={packageInstall.isPending} onClick={() => setDismissedPackageRevision(offeredRevision)}>{m.common_close()}</Button>
            </div>
          </div>
        )}

        <UpdateCard update={update} open={updateCardOpen} />
        {noticesAllowed && !updateCardOpen && <WhatsNew />}
      </div>
      <RecordingLayoutMigration onPrecedenceChange={setLayoutMigrationPrecedence} />
      <LapReprocessProgress />
      <BackgroundProcessingNotice />
      {settingsLoaded && !desktopHost && <RadioAudio />}
      <SparseSplitMigration layoutPrecedence={layoutMigrationPrecedence} onVisibilityChange={setSparseMigrationVisible} />
      <ClassificationMigrationDock suppressed={layoutMigrationPrecedence || sparseMigrationVisible} onVisibilityChange={setClassificationMigrationVisible} />
      <RecordingErrorToasts liveCaptureError={liveCaptureError} opponentRecordingError={opponentRecordingError} />
    </>
  );
}
function DashboardConnection() {
  useWebSocket();
  useSectorSounds(useTelemetryStore((state) => state.sectors), useTelemetryStore((state) => state.isSectorSoundOwner));
  return null;
}

function RootLayout() {
  const router = useRouter();
  const { auth } = Route.useRouteContext();
  const pathname = useRenderedPathname();
  const routeGameId = gameIdForPathname(pathname);
  const storedGameId = useGameStore((state) => state.gameId);
  const gameId = routeGameId ?? (usesStoreGameContext(pathname) ? storedGameId : null);
  useEffect(() => {
    const refresh = () => { void refreshDashboardAuth(router); };
    window.addEventListener("raceiq-auth-required", refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      window.removeEventListener("raceiq-auth-required", refresh);
      window.clearInterval(timer);
    };
  }, [router]);
  return (
    <QueryClientProvider client={queryClient}>
      <FeatureHostsProvider>
        <GameRouteProvider value={gameId}>
          {auth.authenticated && !isOverlayPath(pathname) && <DashboardConnection />}
          {isOverlayPath(pathname) ? <OverlayShell /> : pathname === "/login" || pathname === "/onboarding" ? <Outlet /> : <EngineerVoiceProvider><AppShell /></EngineerVoiceProvider>}
        </GameRouteProvider>
      </FeatureHostsProvider>
    </QueryClientProvider>
  );
}

export const Route = createRootRoute({
  beforeLoad: async ({ location }) => {
    const onAuthPage = isAuthPath(location.pathname);
    const auth = await (onAuthPage ? loadDashboardAuth() : navigationAuth());
    // Overlays load without signing in: OBS browser sources read public data, and the desktop
    // overlay canvas edits its layout through loopback-only routes.
    if (!isOverlayPath(location.pathname)) redirectForAuth(auth, location);
    if (!onAuthPage) await loadGameDataForPath(location.pathname);
    return { auth };
  },
  errorComponent: function AccessUnavailable({ error }) {
    const router = useRouter();
    if (!(error instanceof DashboardAuthUnavailable)) return <ErrorComponent error={error} />;
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-app-bg p-4 text-app-text">
        <p className="text-sm text-status-danger" role="alert">{m.access_unavailable()}</p>
        <Button variant="app-outline" onClick={() => void refreshDashboardAuth(router)}>{m.access_retry()}</Button>
      </div>
    );
  },
  component: RootLayout,
});
