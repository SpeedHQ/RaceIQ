import { Select } from "@base-ui/react/select";
import { getAllGames } from "@raceiq/shared/games/registry"
import type { GameAdapter } from "@raceiq/shared/games/types";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  Binary,
  BookOpen,
  Car,
  Check,
  Code2,
  FlaskConical,
  Gamepad2,
  Gauge,
  History,
  GitCompareArrows,
  House,
  Layers,
  LayoutDashboard,
  type LucideIcon,
  Map as MapIcon,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  UserRound,
  Video,
  MonitorPlay,
  X,
} from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@raceiq/client-ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@raceiq/client-ui/tooltip";
import { m } from "@raceiq/client-platform/messages";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { type GameRouteFeature, supportsGameFeature } from "@raceiq/client-platform/routes/game-routes";
import { isGameContextPath, replaceGameRoutePrefix } from "../lib/sidebar-navigation";
import { ConnectionStatus } from "./ConnectionStatus";

interface AppSidebarProps {
  collapsed: boolean;
  connected: boolean;
  forzaReceiving: boolean;
  hiddenGames: readonly string[];
  mobile: boolean;
  onClose?: () => void;
  onCollapsedChange?: (collapsed: boolean) => void;
  onOpenSettings: () => void;
  onShowUpdate: () => void;
  packetsPerSec: number;
  updateAvailable: boolean;
  updateVersion?: string | null;
}

type SidebarLinkProps = {
  collapsed: boolean;
  exact?: boolean;
  icon: LucideIcon;
  label: string;
  logoSrc?: string;
  onClick?: () => void;
  to: string;
};

function SidebarLink({ collapsed, exact = false, icon: Icon, label, logoSrc, onClick, to }: SidebarLinkProps) {
  const className = `flex min-h-9 items-center gap-2 px-3 text-xs font-semibold transition-colors ${collapsed ? "mx-auto min-h-11 w-12 justify-center rounded-2xl px-0" : ""}`;
  const activeProps = { className: `${className} border-app-accent ${collapsed ? "bg-app-surface-hover" : "bg-app-surface-alt"} text-app-accent` };
  const inactiveProps = { className: `${className} border-transparent text-app-text-muted hover:bg-app-surface-hover hover:text-app-text-secondary` };
  const content = (
    <>
      {logoSrc ? (
        <span
          aria-hidden="true"
          className="h-4 w-5 shrink-0 bg-current [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain]"
          style={{ maskImage: `url(${logoSrc})`, WebkitMaskImage: `url(${logoSrc})` }}
        />
      ) : (
        <Icon className="size-4 shrink-0" />
      )}
      <span className={collapsed ? "sr-only" : "truncate"}>{label}</span>
    </>
  );

  if (!collapsed) {
    return (
      <Link to={to} onClick={onClick} activeOptions={{ exact }} className={className} activeProps={activeProps} inactiveProps={inactiveProps}>
        {content}
      </Link>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger render={<Link to={to} onClick={onClick} activeOptions={{ exact }} className={className} activeProps={activeProps} inactiveProps={inactiveProps} />}>{content}</TooltipTrigger>
      <TooltipContent side="right" role="tooltip">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function SidebarAction({ children, collapsed, label, onClick, className: customClassName }: { children: ReactNode; collapsed: boolean; label: string; onClick: () => void; className?: string }) {
  const className = `w-full min-h-9 justify-start px-3 py-0 text-xs font-semibold ${collapsed ? "mx-auto flex min-h-11 w-12 justify-center rounded-2xl px-0" : "px-3"} ${customClassName ?? ""}`;

  if (!collapsed) {
    return (
      <Button variant="app-ghost" size="app-md" onClick={onClick} aria-label={label} className={className}>
        {children}
      </Button>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="app-ghost" size="app-md" onClick={onClick} aria-label={label} className={className} />}>{children}</TooltipTrigger>
      <TooltipContent side="right" role="tooltip">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

const FEATURE_LINKS: ReadonlyArray<{
  icon: LucideIcon;
  label: () => string;
  segment: string;
  feature?: GameRouteFeature;
}> = [

  { segment: "sessions", label: m.label_sessions, icon: History },
  { segment: "strategy", label: m.race_plan_strategies, icon: SlidersHorizontal, feature: "strategy" },
  { segment: "compare", label: m.label_compare, icon: GitCompareArrows },
  { segment: "driver", label: m.label_driver, icon: UserRound, feature: "driver" },
  { segment: "experiments", label: m.nav_experiments, icon: FlaskConical, feature: "experiments" },
  { segment: "chats", label: m.tab_chats, icon: MessagesSquare },
  { segment: "tracks", label: m.label_tracks, icon: MapIcon },
  { segment: "cars", label: m.label_cars, icon: Car },
  { segment: "setups", label: m.tab_setups, icon: SlidersHorizontal, feature: "setups" },
  { segment: "raw", label: m.tab_raw, icon: Binary, feature: "raw" },
];
const DEV_LINKS: ReadonlyArray<{ icon: LucideIcon; label: string; segment: string }> = [
  { segment: "state", label: "State", icon: Code2 },
  { segment: "telemetry", label: "Native Telemetry", icon: Gauge },
  { segment: "speech", label: "Speech", icon: MessagesSquare },
  { segment: "e2e", label: "E2E Recordings", icon: History },
  { segment: "import", label: "Import Dump", icon: Binary },
  { segment: "model", label: "GT3 Model", icon: FlaskConical },
  { segment: "travel", label: "Replay Travel", icon: GitCompareArrows },
];
const DEV_SPEECH_LINKS = [
  { segment: "spotter", label: "Spotter" },
  { segment: "race-engineer", label: "Race Engineer" },
  { segment: "engineer-replay", label: "Engineer Replay" },
  { segment: "event-queue", label: "Event Queue" },
] as const;

const GAME_LOGO_SRC: Readonly<Partial<Record<string, string>>> = {
  "fm-2023": "/forza-logo.svg",
  "f1-2025": "/f1-logo.svg",
  acc: "/acc-logo.svg",
  "ac-evo": "/acevo-logo.svg",
  lmu: "/lmu-logo.svg",
};

function OverlayNavLinks({ collapsed, onClose }: { collapsed: boolean; onClose?: () => void }) {
  const gameOverlaysEnabled = useFeatureFlag("gameOverlays");
  return (
    <div className="min-h-0 flex-1 overflow-y-auto py-2" aria-label={m.nav_overlays()}>
      <SidebarLink collapsed={collapsed} icon={LayoutDashboard} label={m.dash_page_title()} to="/overlays/dashboards" onClick={onClose} />
      <SidebarLink collapsed={collapsed} icon={Video} label={m.streaming_nav_label()} to="/overlays/streaming" onClick={onClose} />
      {gameOverlaysEnabled && <SidebarLink collapsed={collapsed} icon={MonitorPlay} label={m.nav_game_overlay()} to="/overlays/game" onClick={onClose} />}
    </div>
  );
}

function GameTriggerIcon({ gameId }: { gameId: string }) {
  const logoSrc = GAME_LOGO_SRC[gameId];
  if (!logoSrc) return <Gamepad2 className="size-4 shrink-0 text-app-accent" />;
  return (
    <span
      aria-hidden="true"
      className="h-4 w-5 shrink-0 bg-app-accent [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain]"
      style={{ maskImage: `url(${logoSrc})`, WebkitMaskImage: `url(${logoSrc})` }}
    />
  );
}

function useHoverSelect(showCollapsed: boolean) {
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    },
    [],
  );

  const cancelScheduledClose = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const scheduleClose = (event: React.PointerEvent<HTMLElement>) => {
    if (!showCollapsed || event.pointerType !== "mouse") return;
    cancelScheduledClose();
    closeTimer.current = window.setTimeout(() => setOpen(false), 150);
  };

  const openOnHover = (event: React.PointerEvent<HTMLElement>) => {
    if (!showCollapsed || event.pointerType !== "mouse") return;
    cancelScheduledClose();
    setOpen(true);
  };

  return { open, setOpen, scheduleClose, openOnHover };
}

type SidebarGame = GameAdapter;
type GameSelectorHandlers = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onValueChange: (gameId: string | null) => void;
  openOnHover: (event: React.PointerEvent<HTMLElement>) => void;
  scheduleClose: (event: React.PointerEvent<HTMLElement>) => void;
  onClose?: () => void;
};

function GameSelector({ activeGame, visibleGames, selectItems, showCollapsed, open: gameSelectOpen, onOpenChange: setGameSelectOpen, onValueChange: handleGameChange, openOnHover, scheduleClose, onClose }: GameSelectorHandlers & {
  activeGame: SidebarGame;
  visibleGames: readonly SidebarGame[];
  selectItems: { value: string; label: string }[];
  showCollapsed: boolean;
}) {
  return (
      <div className={showCollapsed ? "py-1" : "border-b border-app-border py-2"}>
        <div className={`flex px-2 ${showCollapsed ? "flex-col items-center gap-1" : "items-center gap-1"}`}>
          <Link
            to="/"
            onClick={onClose}
            aria-label={m.nav_home()}
            className={`flex min-h-9 min-w-0 items-center gap-2 border-l-2 border-transparent px-1 text-xs font-semibold text-app-text-muted transition-colors hover:bg-app-surface-hover hover:text-app-text-secondary ${
              showCollapsed ? "h-11 w-12 justify-center rounded-2xl px-0" : "flex-1"
            }`}
          >
            <House className="size-4 shrink-0" />
            <span className={showCollapsed ? "sr-only" : "truncate"}>{m.nav_home()}</span>
          </Link>
          <Select.Root<string> items={selectItems} value={activeGame.id} open={gameSelectOpen} onOpenChange={setGameSelectOpen} onValueChange={handleGameChange} modal={false}>
            <Select.Trigger
              aria-label={m.label_games()}
              onPointerEnter={openOnHover}
              onPointerLeave={scheduleClose}
              className={`flex min-h-9 min-w-0 items-center gap-2 border text-xs font-semibold text-app-text transition-colors hover:border-app-accent focus-visible:border-app-accent focus-visible:outline-none ${
                showCollapsed ? "h-11 w-12 justify-center rounded-2xl border-transparent bg-app-card px-0" : "max-w-[11rem] flex-1 rounded border-app-border-input bg-app-surface px-2"
              }`}
            >
              <GameTriggerIcon gameId={activeGame.id} />
              <Select.Value className={showCollapsed ? "sr-only" : "truncate"} placeholder={m.label_games()} />
            </Select.Trigger>
            <Select.Portal>
              <Select.Positioner className="z-50" alignItemWithTrigger={false} side={showCollapsed ? "right" : "bottom"} align="start" sideOffset={8} collisionPadding={8}>
                <Select.Popup
                  onPointerEnter={openOnHover}
                  onPointerLeave={scheduleClose}
                  className="z-50 min-w-52 overflow-hidden rounded border border-app-border bg-app-surface p-1 text-app-text"
                >
                  <Select.List>
                    {visibleGames.map((game) => (
                      <Select.Item
                        key={game.id}
                        value={game.id}
                        className="flex cursor-default items-center justify-between gap-3 rounded px-2 py-2 text-sm outline-none data-highlighted:bg-app-surface-alt data-selected:text-app-accent"
                      >
                        <Select.ItemText>{game.displayName}</Select.ItemText>
                        <Select.ItemIndicator>
                          <Check className="size-4" />
                        </Select.ItemIndicator>
                      </Select.Item>
                    ))}
                  </Select.List>
                </Select.Popup>
              </Select.Positioner>
            </Select.Portal>
          </Select.Root>
        </div>
      </div>
  );
}

export function AppSidebar({
  collapsed,
  connected,
  forzaReceiving,
  hiddenGames,
  mobile,
  onClose,
  onCollapsedChange,
  onOpenSettings,
  onShowUpdate,
  packetsPerSec,
  updateAvailable,
  updateVersion,
}: AppSidebarProps): ReactElement {
  const location = useLocation();
  const isDevRoute = location.pathname === "/dev" || location.pathname.startsWith("/dev/");
  const isSpeechRoute = location.pathname.startsWith("/dev/speech/");
  const navigate = useNavigate();
  const activeGame = getAllGames().find((game) => isGameContextPath(location.pathname, [game.routePrefix]));
  const showGameLinks = location.pathname === "/" || location.pathname === "/live" || location.pathname.startsWith("/live/");
  const visibleGames = getAllGames().filter((game) => !hiddenGames.includes(game.id) || game.id === activeGame?.id);
  const selectItems = useMemo(() => visibleGames.map((game) => ({ value: game.id, label: game.displayName })), [visibleGames]);
  const visibleFeatures = activeGame ? FEATURE_LINKS.filter((feature) => !feature.feature || supportsGameFeature(activeGame.routePrefix, feature.feature)) : [];
  const showCollapsed = !mobile && collapsed;
  const showOverlayLinks = location.pathname === "/overlays" || location.pathname.startsWith("/overlays/");
  const { open: gameSelectOpen, setOpen: setGameSelectOpen, scheduleClose, openOnHover } = useHoverSelect(showCollapsed);

  const handleGameChange = (gameId: string | null) => {
    if (gameId === null) return;
    const game = getAllGames().find((candidate) => candidate.id === gameId);
    if (!game || !activeGame) return;
    setGameSelectOpen(false);
    const supportedPageRoots = FEATURE_LINKS.filter((feature) => !feature.feature || supportsGameFeature(game.routePrefix, feature.feature)).map((feature) => feature.segment);
    void navigate({ to: replaceGameRoutePrefix(location.pathname, activeGame.routePrefix, game.routePrefix, supportedPageRoots) });
  };

  const handleSettings = () => {
    onClose?.();
    onOpenSettings();
  };

  const handleUpdate = () => {
    onClose?.();
    onShowUpdate();
  };

  const toggleLabel = collapsed ? m.nav_expand_sidebar() : m.nav_collapse_sidebar();
  const linkGroup = `min-h-0 flex-1 overflow-y-auto py-2 ${showCollapsed ? "flex flex-col gap-1.5" : ""}`;
  const updateLabel = updateVersion ? `${m.root_update_available()} · v${updateVersion}` : m.root_update_available();

  return (
    <TooltipProvider>
      <nav
        aria-label={m.nav_navigation()}
        data-collapsed={mobile ? false : collapsed}
        className={`flex h-full shrink-0 flex-col bg-app-bg text-app-text ${
          mobile ? "w-64 max-w-[80vw] border-l border-app-border" : collapsed ? "w-18" : "w-52 border-r border-app-border"
        } transition-[width] duration-200 motion-reduce:transition-none`}
      >
        <div className={`flex h-14 items-center ${showCollapsed ? "justify-center" : "justify-between border-b border-app-border px-3"}`}>
          {!showCollapsed && <span className="text-sm font-semibold text-app-text">RaceIQ</span>}
          {mobile ? (
            <Button variant="app-ghost" size="icon-sm" onClick={onClose} aria-label="Close navigation">
              <X className="size-4" />
            </Button>
          ) : (
            <SidebarAction collapsed={showCollapsed} label={toggleLabel} onClick={() => onCollapsedChange?.(!collapsed)} className={showCollapsed ? undefined : "w-auto"}>
              {showCollapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
            </SidebarAction>
          )}
        </div>
        {activeGame ? (
          <GameSelector activeGame={activeGame} visibleGames={visibleGames} selectItems={selectItems} showCollapsed={showCollapsed} open={gameSelectOpen}
            onOpenChange={setGameSelectOpen} onValueChange={handleGameChange} openOnHover={openOnHover} scheduleClose={scheduleClose} onClose={onClose} />
        ) : (
          <>
            <div className={showCollapsed ? "py-1" : "border-b border-app-border py-2"}>
              <SidebarLink collapsed={showCollapsed} exact icon={House} label={m.nav_home()} to="/" onClick={onClose} />
            </div>
            {showGameLinks && (
              <div className={linkGroup} aria-label={m.label_games()}>
                {visibleGames.map((game) => (
                  <SidebarLink key={game.id} collapsed={showCollapsed} icon={Gamepad2} logoSrc={GAME_LOGO_SRC[game.id]} label={game.displayName} to={`/${game.routePrefix}`} onClick={onClose} />
                ))}
              </div>
            )}
            {showOverlayLinks && <OverlayNavLinks collapsed={showCollapsed} onClose={onClose} />}
          </>
        )}

        {isDevRoute ? (
          <div className={linkGroup}>
            {DEV_LINKS.map((link) => (
              <div key={link.segment}>
                <SidebarLink collapsed={showCollapsed} icon={link.icon} label={link.label} to={`/dev/${link.segment}`} onClick={onClose} />
                {link.segment === "speech" && isSpeechRoute && (
                  <div className={showCollapsed ? "" : "pl-4"}>
                    {DEV_SPEECH_LINKS.map((speechLink) => <SidebarLink key={speechLink.segment} collapsed={showCollapsed} icon={MessagesSquare} label={speechLink.label} to={`/dev/speech/${speechLink.segment}`} onClick={onClose} />)}
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : activeGame ? (
          <div className={linkGroup}>
            <SidebarLink collapsed={showCollapsed} exact icon={House} label={m.nav_dashboard()} to={`/${activeGame.routePrefix}`} onClick={onClose} />
            {visibleFeatures.map((feature) => (
              <SidebarLink key={feature.segment} collapsed={showCollapsed} icon={feature.icon} label={feature.label()} exact={feature.segment === "setups" && location.pathname.startsWith("/lmu/setups/guides")} to={`/${activeGame.routePrefix}/${feature.segment}`} onClick={onClose} />
            ))}
            {activeGame.id === "lmu" && <SidebarLink collapsed={showCollapsed} icon={BookOpen} label={m.lmu_guide_title()} to="/lmu/setups/guides" onClick={onClose} />}
          </div>
        ) : null}

        <div className={`mt-auto py-2 ${showCollapsed ? "" : "border-t border-app-border pr-2 pl-0"}`}>
          <SidebarLink collapsed={showCollapsed} icon={Radio} label={m.tab_live()} to="/live" onClick={onClose} />
          {import.meta.env.DEV && <SidebarLink collapsed={showCollapsed} icon={Code2} label={m.nav_dev()} to="/dev" onClick={onClose} />}
          {updateAvailable && (
            <SidebarAction collapsed={showCollapsed} label={updateLabel} onClick={handleUpdate}>
              <RefreshCw className="size-4 text-app-accent" />
            </SidebarAction>
          )}
          <SidebarAction collapsed={showCollapsed} label={m.nav_settings()} onClick={handleSettings}>
            <Settings2 className="size-4" />
            <span className={showCollapsed ? "sr-only" : "truncate"}>{m.nav_settings()}</span>
          </SidebarAction>
          <SidebarLink collapsed={showCollapsed} icon={Layers} label={m.nav_overlays()} to="/overlays" onClick={onClose} />
          <ConnectionStatus connected={connected} packetsPerSec={packetsPerSec} forzaReceiving={forzaReceiving} collapsed={showCollapsed} />
        </div>
      </nav>
    </TooltipProvider>
  );
}
