import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { CloudLapImportActivation, RaceIqOnlineProvider } from "@raceiq/online/ui";
import { SparseSplitMigration } from "../components/SparseSplitMigration";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type RefObject } from "react";
import { RecordingLayoutMigration } from "../components/RecordingLayoutMigration";
import { getAllGames } from "@raceiq/shared/games/registry"
import { QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, ErrorComponent, Link, Outlet, redirect, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { Menu } from "lucide-react";
import { NAV_ITEMS, Settings, type SectionId } from "@raceiq/settings/ui";
import type { VersionInfo } from "@raceiq/settings/contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import { FeatureHostsProvider } from "../features/feature-hosts";
import { onlineUiHost } from "../features/online-host";
import { DashboardAuthUnavailable, loadDashboardAuth, navigationAuth, refreshDashboardAuth, type AuthStatus } from "@/lib/dashboard-auth";
import { useSettings } from "@/hooks/settings";
import { applyLocale } from "@/lib/locale";
import { m } from "@/paraglide/messages";
import { getLocale, isLocale } from "@/paraglide/runtime";
import { AppSidebar } from "../components/AppSidebar";
import { ResponsiveWorkspace } from "../components/ResponsiveWorkspace";
import { LapReprocessProgress } from "../components/LapReprocessProgress";
import { BackgroundProcessingNotice } from "../components/BackgroundProcessingNotice";
import { DesktopUpdateDialog } from "../components/DesktopUpdateDialog";
import { UpdateModal } from "../components/UpdateModal";
import { Button } from "../components/ui/button";
import { ClassificationMigrationDock } from "../components/ClassificationMigration";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useWebSocket } from "../hooks/useWebSocket";
import { queryClient } from "../lib/queryClient";
import { queryKeys } from "../hooks/query-keys";
import { telemetryStore, useTelemetryStore } from "../stores/telemetry";
import { RadioPlaybackController, useLiveEngineerVoicePackMutation, useLiveEngineerVoicePackStatus } from "@raceiq/live-engineer/ui";
import { isRadioEnabledForAnyGame } from "@raceiq/shared/racing/radio-callouts";
import { useFeatureFlag } from "@raceiq/runtime-config/feature-flags-react";
import { gameIdForPathname } from "../lib/game-routes";
import { uiStore, useUiStore } from "../stores/ui";
import { GameRouteProvider, gameStore, usesStoreGameContext, useGameStore } from "../stores/game";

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

function isRadioPath(pathname: string) {
  return pathname === "/radio" || pathname === "/radio/";
}

const RADIO_SETTINGS_REFRESH_MS = 5000;

/** Desktop radio window: never focused, so refetch-on-focus cannot keep settings current. */
function RadioShell() {
  useWebSocket({ radioSink: true });
  const { settingsLoaded } = useSettings();
  const liveSpotterEngineer = useFeatureFlag("liveSpotterEngineer");
  useEffect(() => {
    const timer = window.setInterval(() => void queryClient.invalidateQueries({ queryKey: queryKeys.settings }), RADIO_SETTINGS_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, []);
  return <>
    <Outlet />
    {settingsLoaded && liveSpotterEngineer && <RadioPlaybackController />}
  </>;
}


let _gamePrefixes: string[] | null = null;
function getGamePrefixes() {
  if (_gamePrefixes === null) {
    _gamePrefixes = getAllGames().map((g) => `/${g.routePrefix}`);
  }
  return _gamePrefixes;
}

function useUpdateCheck() {
  return useTelemetryStore((s) => s.versionInfo);
}

function consumeUpdateParam(): boolean {
  const params = new URLSearchParams(window.location.search);
  if (!params.has("update")) return false;
  params.delete("update");
  const clean = params.toString();
  window.history.replaceState({}, "", window.location.pathname + (clean ? `?${clean}` : ""));
  return true;
}

function WebUpdateModal({ info, fallbackVersion, onClose }: { info: Partial<VersionInfo>; fallbackVersion: string | null; onClose: () => void }) {
  return <UpdateModal version={info.latest ?? fallbackVersion ?? "?"} currentVersion={info.current ?? "?"} newReleases={info.newReleases ?? []} fullReleaseNotes={info.fullReleaseNotes ?? null} currentReleaseNotes={info.currentReleaseNotes ?? null} currentReleaseDate={info.currentReleaseDate ?? null} updatesDisabled={info.updatesDisabled ?? true} externalUpdateUrl={info.externalUpdateUrl} onClose={onClose} />;
}

function UpdateDialogs({ updateState, updateAvailable, visible, onClose }: { updateState: VersionInfo | null; updateAvailable: string | null; visible: boolean; onClose: () => void }) {
  if (!visible) return null;
  if (updateState?.desktop) {
    return updateState.latest ? <DesktopUpdateDialog version={updateState.latest} currentVersion={updateState.current} release={updateState.desktopRelease} onClose={onClose} /> : null;
  }
  return <WebUpdateModal info={updateState ?? {}} fallbackVersion={updateAvailable} onClose={onClose} />;
}

function MobileNavDrawer({ sidebarProps, onClose }: { sidebarProps: ShellSidebarProps; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex justify-end @3xl/shell:hidden">
      <Button type="button" aria-label={m.nav_close_navigation()} onClick={onClose} className="absolute inset-0 bg-app-bg/60" />
      <div className="relative h-full">
        <AppSidebar {...sidebarProps} collapsed={false} mobile onClose={onClose} />
      </div>
    </div>
  );
}

type ShellSidebarProps = Omit<ComponentProps<typeof AppSidebar>, "mobile" | "collapsed">;

// Async root beforeLoad keeps the previous page mounted while `location` already
// points at the next URL; game context must follow the page actually rendered.
function useRenderedPathname(): string {
  return useRouterState({ select: (state) => (state.resolvedLocation ?? state.location).pathname });
}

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

function settingsSectionId(value: string | null | undefined): SectionId | undefined {
  return NAV_ITEMS.find((item) => item.id === value)?.id;
}

function replaceSettingsParam(section: SectionId | null) {
  const url = new URL(window.location.href);
  if (section) url.searchParams.set("settings", section);
  else url.searchParams.delete("settings");
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

/** Keeps the settings dialog and `?settings=<section>` in step so a section can be linked to and survives reload. */
function useSettingsRoute(open: boolean, section: string | undefined) {
  const { openSettings, closeSettings } = uiStore.actions;
  const href = useRouterState({ select: (state) => state.location.href });
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has("settings")) openSettings(settingsSectionId(params.get("settings")));
  }, [href, openSettings]);
  useEffect(() => {
    if (open) replaceSettingsParam(settingsSectionId(section) ?? "general");
  }, [open, section]);
  return useCallback(() => {
    closeSettings();
    replaceSettingsParam(null);
  }, [closeSettings]);
}

function useOnboardingRoute(open: boolean) {
  const navigate = useNavigate();
  const { closeOnboarding } = uiStore.actions;
  useEffect(() => {
    if (!open) return;
    void navigate({ href: "/onboarding?welcome=true&step=welcome" });
    closeOnboarding();
  }, [open, navigate, closeOnboarding]);
}

function SettingsDialog({ open, section, container, onClose }: { open: boolean; section: string | undefined; container: RefObject<HTMLDivElement | null>; onClose: () => void }) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogPrimitive.Portal container={container}>
        <div className="fixed inset-0 z-50 flex items-stretch justify-center @3xl/shell:items-start @3xl/shell:py-12">
          <DialogPrimitive.Backdrop className="absolute inset-0 bg-app-bg/60" />
          <DialogPrimitive.Popup aria-modal="true" className="relative h-full w-full overflow-hidden bg-app-bg outline-none @3xl/shell:max-w-4xl @3xl/shell:rounded-lg @3xl/shell:border @3xl/shell:border-app-border">
            <div className="flex items-center justify-between border-b border-app-border bg-app-surface px-4 py-3">
              <DialogPrimitive.Title className="text-app-heading font-semibold text-app-text">{m.nav_settings()}</DialogPrimitive.Title>
              <DialogPrimitive.Close render={<Button type="button" aria-label={m.nav_close_settings()} className="text-app-heading leading-none text-app-text-muted hover:text-app-text" />}>
                &times;
              </DialogPrimitive.Close>
            </div>
            <div className="h-[calc(100%-3rem)]">
              <Settings initialSection={settingsSectionId(section)} onSectionChange={(next) => uiStore.actions.openSettings(next)} onClose={onClose} />
            </div>
          </DialogPrimitive.Popup>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function RecordingErrorToasts({ liveCaptureError, opponentRecordingError }: { liveCaptureError: string | null; opponentRecordingError: string | null }) {
  return (
    <>
      {liveCaptureError && <div role="alert" className="fixed bottom-4 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-start gap-3 border border-status-danger/40 bg-app-surface px-4 py-3 text-sm text-app-danger">
        <p className="min-w-0 whitespace-pre-wrap break-words">{liveCaptureError}</p>
        <Button type="button" variant="app-ghost" size="app-sm" aria-label="Dismiss recording failure" onClick={() => telemetryStore.actions.setLiveCaptureError(null)} className="shrink-0">Dismiss</Button>
      </div>}
      {opponentRecordingError && <div role="alert" className="fixed bottom-20 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-start gap-3 border border-status-warning/40 bg-app-surface px-4 py-3 text-sm text-app-text">
        <p className="min-w-0 whitespace-pre-wrap break-words">{m.opponent_recording_failed({ error: opponentRecordingError })}</p>
        <Button type="button" variant="app-ghost" size="app-sm" aria-label={m.opponent_recording_dismiss()} onClick={() => telemetryStore.actions.setOpponentRecordingError(null)} className="shrink-0">{m.opponent_recording_dismiss()}</Button>
      </div>}
    </>
  );
}

function AppShell() {
  const shellRef = useRef<HTMLDivElement>(null);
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
  const updateState = useUpdateCheck();
  const updateAvailable = useTelemetryStore((s) => s.updateAvailable);
  const updateProgress = useTelemetryStore((s) => s.updateProgress);
  const liveSpotterEngineer = useFeatureFlag("liveSpotterEngineer");
  // The desktop host plays radio audio in its hidden radio window; the main window must stay silent.
  const desktopHost = displaySettings.launchOnLoginOwner === "desktop";
  const radioEnabled = liveSpotterEngineer && isRadioEnabledForAnyGame(displaySettings);
  const packageStatus = useLiveEngineerVoicePackStatus(radioEnabled);
  const [dismissedPackageRevision, setDismissedPackageRevision] = useLocalStorage<string | null>("raceiq-dismissed-live-engineer-package", null);
  const offeredRevision = packageStatus.data?.latestVersion ?? null;
  const showPackageUpdate = radioEnabled && packageStatus.data?.updateAvailable === true && offeredRevision !== null && dismissedPackageRevision !== offeredRevision;
  const packageInstall = useLiveEngineerVoicePackMutation("install");
  const showSettings = useUiStore((s) => s.settingsOpen);
  const settingsSection = useUiStore((s) => s.settingsSection);
  const liveCaptureError = useTelemetryStore((s) => s.liveCaptureError);
  const opponentRecordingError = useTelemetryStore((s) => s.opponentRecordingError);
  const onboardingOpen = useUiStore((s) => s.onboardingOpen);
  const { openSettings } = uiStore.actions;
  const closeSettings = useSettingsRoute(showSettings, settingsSection);
  useOnboardingRoute(onboardingOpen);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const closeMobileNav = useCallback(() => setMobileNavOpen(false), []);
  const [sidebarCollapsed, setSidebarCollapsed] = useLocalStorage<boolean>("raceiq-sidebar-collapsed", false);
  const [showUpdateModal, setShowUpdateModal] = useState(consumeUpdateParam);
  const pathname = useRenderedPathname();
  useGameFromRoute(pathname, gameIdForPathname(pathname));
  const hiddenGames: string[] = displaySettings.hiddenGames ?? [];

  // Close mobile drawer on route change, but keep it open when the user
  // lands on a bare game root (e.g. /fm23) so they can pick a feature next.
  useCloseMobileNavOnRoute(pathname, closeMobileNav);
  const sidebarProps: ShellSidebarProps = {
    connected,
    forzaReceiving: isRaceOn,
    hiddenGames,
    onOpenSettings: openSettings,
    onShowUpdate: () => setShowUpdateModal(true),
    packetsPerSec,
    updateAvailable: !updateState?.updatesDisabled && (updateState?.updateAvailable ?? false),
    updateVersion: updateState?.updatesDisabled ? null : (updateState?.latest ?? null),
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
        {liveSpotterEngineer && !desktopHost && <RadioPlaybackController />}
      </div>
    );
  }

  return (
    <>
      <div ref={shellRef} className="@container/shell flex h-screen min-h-0 bg-app-bg text-app-text">
        <aside className="hidden h-full shrink-0 @3xl/shell:block">
          <AppSidebar {...sidebarProps} collapsed={sidebarCollapsed} mobile={false} onCollapsedChange={setSidebarCollapsed} />
        </aside>

        <div className="flex min-w-0 min-h-0 flex-1 flex-col">
          <header className="flex min-h-14 items-center justify-between border-b border-app-border px-3 @3xl/shell:hidden">
            <Link to="/" className="text-sm font-semibold text-app-text transition-colors hover:text-app-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-app-accent">
              RaceIQ
            </Link>
            <Button type="button" onClick={() => setMobileNavOpen(true)} className="p-3 text-app-text-secondary hover:text-app-text" aria-label={m.nav_open_navigation()}>
              <Menu className="size-6" />
            </Button>
          </header>
          <main className="min-h-0 min-w-0 flex-1 overflow-hidden">
            <ResponsiveWorkspace>
              <Outlet key={uiLocale} />
            </ResponsiveWorkspace>
          </main>
        </div>

        {mobileNavOpen && <MobileNavDrawer sidebarProps={sidebarProps} onClose={closeMobileNav} />}

        <SettingsDialog open={showSettings} section={settingsSection} container={shellRef} onClose={closeSettings} />

        {showPackageUpdate && !showSettings && !onboardingOpen && !layoutMigrationPrecedence && !sparseMigrationVisible && !classificationMigrationVisible && (
          <div role="status" style={{ bottom: "calc(1rem + var(--radio-dock-clearance, 0px))" }} className="fixed right-4 z-40 flex w-96 max-w-[calc(100vw-2rem)] flex-col items-start gap-3 rounded-lg border border-app-border bg-app-surface p-4 shadow-lg">
            <p className="text-sm text-app-text">{m.live_engineer_package_update_prompt({ version: offeredRevision })}</p>
            {packageInstall.error && <p role="alert" className="text-sm text-status-danger">{m.live_engineer_package_error()}</p>}
            <div className="flex gap-2">
              <Button size="sm" disabled={packageInstall.isPending || packageStatus.data?.installing} onClick={() => packageInstall.mutate()}>{packageInstall.isPending ? m.live_engineer_package_installing() : m.live_engineer_package_update()}</Button>
              <Button size="sm" variant="outline" disabled={packageInstall.isPending} onClick={() => setDismissedPackageRevision(offeredRevision)}>{m.common_close()}</Button>
            </div>
          </div>
        )}

        <UpdateDialogs updateState={updateState} updateAvailable={updateAvailable} visible={showUpdateModal || Boolean(updateProgress)} onClose={() => setShowUpdateModal(false)} />
      </div>
      <RecordingLayoutMigration onPrecedenceChange={setLayoutMigrationPrecedence} />
      <LapReprocessProgress />
      <BackgroundProcessingNotice />
      {liveSpotterEngineer && !desktopHost && <RadioPlaybackController />}
      <SparseSplitMigration layoutPrecedence={layoutMigrationPrecedence} onVisibilityChange={setSparseMigrationVisible} />
      <ClassificationMigrationDock suppressed={layoutMigrationPrecedence || sparseMigrationVisible} onVisibilityChange={setClassificationMigrationVisible} />
      <RecordingErrorToasts liveCaptureError={liveCaptureError} opponentRecordingError={opponentRecordingError} />
    </>
  );
}
/** Registers as a radio sink only where AppShell mounts RadioPlaybackController. */
function DashboardConnection({ appShell }: { appShell: boolean }) {
  const { displaySettings, settingsLoaded } = useSettings({ enabled: appShell });
  const liveSpotterEngineer = useFeatureFlag("liveSpotterEngineer");
  if (appShell && !settingsLoaded) return null;
  return <OpenSocket radioSink={appShell && liveSpotterEngineer && displaySettings.launchOnLoginOwner !== "desktop"} />;
}

function OpenSocket({ radioSink }: { radioSink: boolean }) {
  useWebSocket({ radioSink });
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
        <RaceIqOnlineProvider host={onlineUiHost}>
        <GameRouteProvider value={gameId}>
          {auth.authenticated && auth.onboardingComplete && !isOverlayPath(pathname) && !isRadioPath(pathname) && <CloudLapImportActivation />}
          {auth.authenticated && !isRadioPath(pathname) && !isOverlayPath(pathname) && <DashboardConnection appShell={pathname !== "/login" && pathname !== "/onboarding"} />}
          {isOverlayPath(pathname) ? <OverlayShell /> : isRadioPath(pathname) ? <RadioShell /> : pathname === "/login" || pathname === "/onboarding" ? <Outlet /> : <AppShell />}
        </GameRouteProvider>
        </RaceIqOnlineProvider>
      </FeatureHostsProvider>
    </QueryClientProvider>
  );
}

function redirectForAuth(
  auth: AuthStatus,
  location: { pathname: string; href: string; searchStr: string },
): void {
  const { pathname, href } = location;
  if (auth.pending) {
    const completingDiscordLogin = pathname === "/login" && new URLSearchParams(location.searchStr).get("discord") === "complete";
    if (pathname !== "/onboarding" && !completingDiscordLogin) throw redirect({ to: "/onboarding", search: { redirect: href, welcome: undefined, step: undefined } });
    return;
  }
  if (!auth.authenticated) {
    if (pathname !== "/login") throw redirect({ to: "/login", search: { redirect: href, discord: undefined } });
    return;
  }
  const onAuthPage = pathname === "/login" || pathname === "/onboarding";
  if (!onAuthPage && (!auth.onboardingComplete || new URLSearchParams(location.searchStr).has("welcome"))) {
    throw redirect({ to: "/onboarding", search: { redirect: href, welcome: true, step: undefined } });
  }
}

export const Route = createRootRoute({
  beforeLoad: async ({ location }) => {
    const onAuthPage = location.pathname === "/login" || location.pathname === "/onboarding";
    const auth = await (onAuthPage ? loadDashboardAuth() : navigationAuth());
    // Overlays load without signing in: OBS browser sources read public data, and the desktop
    // overlay canvas edits its layout through loopback-only routes.
    if (isOverlayPath(location.pathname) || isRadioPath(location.pathname)) return { auth };
    redirectForAuth(auth, location);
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
