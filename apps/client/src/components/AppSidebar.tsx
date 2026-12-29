import { Select } from "@base-ui/react/select";
import { getAllGames } from "@raceiq/shared/games/registry"
import type { GameAdapter } from "@raceiq/shared/games/types";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { Binary, BookOpen, Check, ChevronDown, Code2, FlaskConical, Gauge, GitCompareArrows, History, LayoutDashboard, MessagesSquare, MonitorPlay, RefreshCw, Video, X } from "lucide-react";
import { type ComponentType, type ReactElement, type ReactNode, useMemo, useState } from "react";
import { Button } from "@raceiq/client-ui/button";
import { m } from "@raceiq/client-platform/messages";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { type GameRouteFeature, supportsGameFeature } from "@raceiq/client-platform/routes/game-routes";
import { isGameContextPath, replaceGameRoutePrefix } from "../lib/sidebar-navigation";
import { ConnectionStatus } from "./ConnectionStatus";
import {
  CarsIcon, ChatsIcon, CompareIcon, DashboardIcon, DevIcon, DriverIcon, ExperimentsIcon, HomeIcon, LiveIcon, OverlaysIcon, RacePlansIcon, RawIcon, SessionsIcon, SettingsIcon, SetupsIcon, TracksIcon,
} from "./sidebar-icons";

interface AppSidebarProps {
  connected: boolean;
  forzaReceiving: boolean;
  hiddenGames: readonly string[];
  mobile: boolean;
  onClose?: () => void;
  onOpenSettings: () => void;
  onShowUpdate: () => void;
  packetsPerSec: number;
  updateAvailable: boolean;
  updateVersion?: string | null;
}

type SidebarIcon = ComponentType<{ className?: string }>;

const ROW = "group/item flex min-h-9.5 w-full shrink-0 items-center gap-3 rounded-xl pl-2.5 pr-3 text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-app-accent";
const IDLE = "text-app-text-secondary hover:bg-app-card hover:text-app-text";
const LABEL =
  "min-w-0 whitespace-nowrap transition-opacity duration-150 motion-reduce:transition-none group-data-[rail]/nav:opacity-0 group-data-[rail]/nav:group-hover/nav:opacity-100 group-data-[rail]/nav:group-has-[:focus-visible]/nav:opacity-100 group-data-[rail]/nav:group-has-[[aria-expanded=true]]/nav:opacity-100";
const RAIL_WIDTH = "absolute inset-y-0 left-0 w-13 border-transparent transition-[width] duration-150 motion-reduce:transition-none";
const RAIL_OPEN =
  "hover:w-60 hover:border-app-selected has-[:focus-visible]:w-60 has-[:focus-visible]:border-app-selected has-[[aria-expanded=true]]:w-60 has-[[aria-expanded=true]]:border-app-selected";

type SidebarLinkProps = {
  children: ReactNode;
  exact?: boolean;
  label: string;
  onClick?: () => void;
  to: string;
};

function SidebarLink({ children, exact = false, label, onClick, to }: SidebarLinkProps) {
  return (
    <Link to={to} onClick={onClick} activeOptions={{ exact }} className={ROW} activeProps={{ className: "bg-app-selected text-app-text" }} inactiveProps={{ className: IDLE }}>
      {children}
      <span className={LABEL}>{label}</span>
    </Link>
  );
}

function IconLink({ icon: Icon, ...link }: Omit<SidebarLinkProps, "children"> & { icon: SidebarIcon }) {
  return (
    <SidebarLink {...link}>
      <Icon className="size-5 shrink-0" />
    </SidebarLink>
  );
}

function SidebarAction({ icon: Icon, label, onClick }: { icon: SidebarIcon; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`${ROW} ${IDLE}`}>
      <Icon className="size-5 shrink-0" />
      <span className={LABEL}>{label}</span>
    </button>
  );
}

type FeatureLink = { icon: SidebarIcon; label: () => string; segment: string; feature?: GameRouteFeature };

const DRIVING_LINKS: readonly FeatureLink[] = [
  { segment: "sessions", label: m.label_sessions, icon: SessionsIcon },
  { segment: "compare", label: m.label_compare, icon: CompareIcon },
  { segment: "driver", label: m.label_driver, icon: DriverIcon, feature: "driver" },
];
const GARAGE_LINKS: readonly FeatureLink[] = [
  { segment: "strategy", label: m.race_plan_strategies, icon: RacePlansIcon, feature: "strategy" },
  { segment: "experiments", label: m.nav_experiments, icon: ExperimentsIcon, feature: "experiments" },
  { segment: "setups", label: m.tab_setups, icon: SetupsIcon, feature: "setups" },
  { segment: "chats", label: m.tab_chats, icon: ChatsIcon },
];
const LIBRARY_LINKS: readonly FeatureLink[] = [
  { segment: "tracks", label: m.label_tracks, icon: TracksIcon },
  { segment: "cars", label: m.label_cars, icon: CarsIcon },
  { segment: "raw", label: m.tab_raw, icon: RawIcon, feature: "raw" },
];
const FEATURE_LINKS = [...DRIVING_LINKS, ...GARAGE_LINKS, ...LIBRARY_LINKS];

const supportedLinks = (links: readonly FeatureLink[], routePrefix: string) =>
  links.filter((link) => !link.feature || supportsGameFeature(routePrefix, link.feature));

const DEV_LINKS: ReadonlyArray<{ icon: SidebarIcon; label: string; segment: string }> = [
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
  "fm-2023": "/forza-mark.svg",
  "f1-2025": "/f1-logo.svg",
  acc: "/acc-mark.svg",
  "ac-evo": "/acevo-mark.svg",
  lmu: "/lmu-logo.svg",
};

const LINKS = "min-h-0 flex-1 overflow-x-hidden overflow-y-auto pt-2.5 [scrollbar-width:none]";

function OverlayNavLinks({ onClose }: { onClose?: () => void }) {
  const gameOverlaysEnabled = useFeatureFlag("gameOverlays");
  return (
    <div className={LINKS} aria-label={m.nav_overlays()}>
      <IconLink icon={LayoutDashboard} label={m.dash_page_title()} to="/overlays/dashboards" onClick={onClose} />
      <IconLink icon={Video} label={m.streaming_nav_label()} to="/overlays/streaming" onClick={onClose} />
      {gameOverlaysEnabled && <IconLink icon={MonitorPlay} label={m.nav_game_overlay()} to="/overlays/game" onClick={onClose} />}
    </div>
  );
}

const GAME_LETTERS: Readonly<Partial<Record<string, string>>> = { iracing: "iR" };

function GameLogo({ game }: { game: GameAdapter }) {
  const logoSrc = GAME_LOGO_SRC[game.id];
  if (!logoSrc) {
    return (
      <span aria-hidden="true" className="-mx-2.5 w-10 shrink-0 text-center text-xs font-bold tracking-tight">
        {GAME_LETTERS[game.id] ?? game.shortName}
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="-mx-1.5 h-5.5 w-8 shrink-0 bg-current [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain]"
      style={{ maskImage: `url(${logoSrc})`, WebkitMaskImage: `url(${logoSrc})` }}
    />
  );
}

function GameSelector({ activeGame, visibleGames, onValueChange }: { activeGame: GameAdapter; visibleGames: readonly GameAdapter[]; onValueChange: (gameId: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const items = useMemo(() => visibleGames.map((game) => ({ value: game.id, label: game.displayName })), [visibleGames]);
  return (
    <Select.Root<string>
      items={items}
      value={activeGame.id}
      open={open}
      onOpenChange={setOpen}
      onValueChange={(gameId) => {
        setOpen(false);
        onValueChange(gameId);
      }}
      modal={false}
    >
      <Select.Trigger aria-label={m.label_games()} className={`${ROW} min-h-10.5 font-semibold text-app-text hover:bg-app-card`}>
        <GameLogo game={activeGame} />
        <Select.Value className={`${LABEL} w-31 shrink-0 leading-tight whitespace-normal!`} placeholder={m.label_games()} />
        <ChevronDown className={`${LABEL} ml-auto size-4 shrink-0 text-app-text-secondary`} />
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner className="z-50" alignItemWithTrigger={false} side="bottom" align="start" sideOffset={6} collisionPadding={8}>
          <Select.Popup className="z-50 min-w-56 overflow-hidden rounded-2xl bg-app-card-raised p-1.5 text-app-text shadow-xl">
            <Select.List>
              {visibleGames.map((game) => (
                <Select.Item
                  key={game.id}
                  value={game.id}
                  className="flex min-h-9 cursor-default items-center justify-between gap-3 rounded-xl px-3 text-sm text-app-text-secondary outline-none data-highlighted:bg-app-selected data-highlighted:text-app-text data-selected:text-app-text"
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
  );
}

function DevNavLinks({ pathname, onClose }: { pathname: string; onClose?: () => void }) {
  const isSpeechRoute = pathname.startsWith("/dev/speech/");
  return (
    <div className={LINKS}>
      {DEV_LINKS.map((link) => (
        <div key={link.segment}>
          <IconLink icon={link.icon} label={link.label} to={`/dev/${link.segment}`} onClick={onClose} />
          {link.segment === "speech" &&
            isSpeechRoute &&
            DEV_SPEECH_LINKS.map((speechLink) => <IconLink key={speechLink.segment} icon={MessagesSquare} label={speechLink.label} to={`/dev/speech/${speechLink.segment}`} onClick={onClose} />)}
        </div>
      ))}
    </div>
  );
}

function GamePageLinks({ game, pathname, onClose }: { game: GameAdapter; pathname: string; onClose?: () => void }) {
  const featureLink = (link: FeatureLink) => (
    <IconLink
      key={link.segment}
      icon={link.icon}
      label={link.label()}
      exact={link.segment === "setups" && pathname.startsWith("/lmu/setups/guides")}
      to={`/${game.routePrefix}/${link.segment}`}
      onClick={onClose}
    />
  );
  return (
    <div className={`${LINKS} space-y-3.5`}>
      <div>
        <IconLink exact icon={DashboardIcon} label={m.nav_dashboard()} to={`/${game.routePrefix}`} onClick={onClose} />
        {supportedLinks(DRIVING_LINKS, game.routePrefix).map(featureLink)}
      </div>
      <div>
        {supportedLinks(GARAGE_LINKS, game.routePrefix).map(featureLink)}
        {game.id === "lmu" && <IconLink icon={BookOpen} label={m.lmu_guide_title()} to="/lmu/setups/guides" onClick={onClose} />}
      </div>
      <div>{supportedLinks(LIBRARY_LINKS, game.routePrefix).map(featureLink)}</div>
    </div>
  );
}

function TopLevelLinks({ pathname, visibleGames, onClose }: { pathname: string; visibleGames: readonly GameAdapter[]; onClose?: () => void }) {
  const showGameLinks = pathname === "/" || pathname === "/live" || pathname.startsWith("/live/");
  const showOverlayLinks = pathname === "/overlays" || pathname.startsWith("/overlays/");
  return (
    <>
      {showGameLinks && (
        <div className={LINKS} aria-label={m.label_games()}>
          {visibleGames.map((game) => (
            <SidebarLink key={game.id} label={game.displayName} to={`/${game.routePrefix}`} onClick={onClose}>
              <GameLogo game={game} />
            </SidebarLink>
          ))}
        </div>
      )}
      {showOverlayLinks && <OverlayNavLinks onClose={onClose} />}
    </>
  );
}

export function AppSidebar({
  connected,
  forzaReceiving,
  hiddenGames,
  mobile,
  onClose,
  onOpenSettings,
  onShowUpdate,
  packetsPerSec,
  updateAvailable,
  updateVersion,
}: AppSidebarProps): ReactElement {
  const location = useLocation();
  const isDevRoute = location.pathname === "/dev" || location.pathname.startsWith("/dev/");
  const navigate = useNavigate();
  const activeGame = getAllGames().find((game) => isGameContextPath(location.pathname, [game.routePrefix]));
  const visibleGames = getAllGames().filter((game) => !hiddenGames.includes(game.id) || game.id === activeGame?.id);

  const handleGameChange = (gameId: string | null) => {
    if (gameId === null) return;
    const game = getAllGames().find((candidate) => candidate.id === gameId);
    if (!game || !activeGame) return;
    const supportedPageRoots = supportedLinks(FEATURE_LINKS, game.routePrefix).map((link) => link.segment);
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

  const updateLabel = updateVersion ? `${m.root_update_available()} · v${updateVersion}` : m.root_update_available();
  const homeLink = <IconLink exact icon={HomeIcon} label={m.nav_home()} to="/" onClick={onClose} />;

  const nav = (
    <nav
      aria-label={m.nav_navigation()}
      data-rail={mobile ? undefined : ""}
      className={`group/nav flex h-full flex-col overflow-hidden border-r bg-app-bg px-1.5 py-2 text-app-text ${mobile ? "w-64 max-w-[80vw] border-app-border" : `${RAIL_WIDTH} ${RAIL_OPEN}`}`}
    >
      {mobile && (
        <div className="flex h-11 shrink-0 items-center justify-between pl-2.5">
          <span className="text-sm font-semibold">RaceIQ</span>
          <Button variant="app-ghost" size="icon-sm" onClick={onClose} aria-label={m.nav_close_navigation()}>
            <X className="size-4" />
          </Button>
        </div>
      )}
      {homeLink}
      {activeGame ? (
        <GameSelector activeGame={activeGame} visibleGames={visibleGames} onValueChange={handleGameChange} />
      ) : (
        <TopLevelLinks pathname={location.pathname} visibleGames={visibleGames} onClose={onClose} />
      )}

      {isDevRoute ? (
        <DevNavLinks pathname={location.pathname} onClose={onClose} />
      ) : activeGame ? (
        <GamePageLinks game={activeGame} pathname={location.pathname} onClose={onClose} />
      ) : null}

      <div className="mt-auto shrink-0 pt-2">
        <IconLink icon={LiveIcon} label={m.tab_live()} to="/live" onClick={onClose} />
        <IconLink icon={OverlaysIcon} label={m.nav_overlays()} to="/overlays" onClick={onClose} />
        {updateAvailable && <SidebarAction icon={RefreshCw} label={updateLabel} onClick={handleUpdate} />}
        <SidebarAction icon={SettingsIcon} label={m.nav_settings()} onClick={handleSettings} />
        {import.meta.env.DEV && <IconLink icon={DevIcon} label={m.nav_dev()} to="/dev" onClick={onClose} />}
        <ConnectionStatus connected={connected} packetsPerSec={packetsPerSec} forzaReceiving={forzaReceiving} labelClassName={LABEL} />
      </div>
    </nav>
  );

  return mobile ? nav : <div className="relative h-full w-13">{nav}</div>;
}
