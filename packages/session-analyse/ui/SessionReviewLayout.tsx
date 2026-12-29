import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { Link, Outlet, useLocation, useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import { ArrowLeft, Sparkles } from "lucide-react";
import { type ComponentType, createContext, type RefObject, useCallback, useContext, useEffect, useRef, useState } from "react";
import { supportsCoaching } from "./CoachingView";
import { ReviewOverviewSkeleton } from "./OverviewSkeleton";
import { SESSION_CHAT_ID, type SessionAiChatProps, SessionChat } from "./SessionChat";
import { SessionLapSelectionDialog } from "./SessionLapSelectionDialog";
import { type LapReview, useLapReview } from "./useLapReview";
import { IRacingIncidentReport } from "./IRacingIncidentReport";
import { useSessionRecapWithEvidence } from "@raceiq/client-platform/hooks/session-queries";
import { m } from "@raceiq/client-platform/messages";
import { getGame } from "@raceiq/shared/games/registry";
import { getGameRoute } from "@raceiq/client-platform/stores/game";
import { Button } from "@raceiq/client-ui/button";

type ReviewParams = { gameid: string; sessionId: string };

interface SessionReview {
  sessionId: number;
  sessionLabel: string;
  review: LapReview;
  focusLap: LapMeta;
  /** Parent path of the session's views. */
  basePath: string;
  /** Route params of the session's views. */
  params: ReviewParams;
}

const SessionReviewContext = createContext<SessionReview | null>(null);

export function useSessionReview(): SessionReview {
  const value = useContext(SessionReviewContext);
  if (!value) throw new Error("Session review views must render inside SessionReviewLayout");
  return value;
}

/** `onOpen` replaces the plain navigation of an unmodified click. */
type ReviewLink = { view: "debrief" | "coaching" | "time-loss" | "track"; label: string; keepsLaps?: boolean; onOpen?: () => void };

interface SessionReviewLayoutProps {
  gameId: GameId;
  sessionId: number;
  sessionLabel: string;
  trackName: string;
  laps: LapMeta[];
  /** The chat about the focus lap. Without one the header has no chat button. */
  AiChat?: ComponentType<SessionAiChatProps>;
  onBack: () => void;
  onDrillIntoLap: (lap: LapMeta) => void;
}

/** Shared chrome for the session analyse routes: lap selection, view links and the selected laps' telemetry. */
export function SessionReviewLayout({ gameId, sessionId, sessionLabel, trackName, laps, AiChat, onBack, onDrillIntoLap }: SessionReviewLayoutProps) {
  const carName = useSessionRecapWithEvidence(sessionId, gameId).data?.carName;
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { laps?: string };
  const pathname = useLocation({ select: (location) => location.pathname.replace(/\/$/, "") });
  const routerIdle = useRouterState({ select: (state) => state.status === "idle" });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [openingAnalyse, setOpeningAnalyse] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const chatButtonRef = useRef<HTMLButtonElement>(null);
  const closeChat = useCallback(() => {
    setChatOpen(false);
    chatButtonRef.current?.focus();
  }, []);
  const review = useLapReview({ gameId, laps, mode: "session" });
  const { displayedLaps, displayedLapIds, primaryLapId, selectionInvalid, focusLap, aligned } = review;
  const basePath = `${getGameRoute(gameId)}/sessions/${sessionId}/analyse`;
  const params: ReviewParams = { gameid: getGame(gameId).routePrefix, sessionId: String(sessionId) };
  const analysePath = `${basePath}/track`;
  const openLapDialog = (thenAnalyse: boolean) => {
    setOpeningAnalyse(thenAnalyse);
    setDialogOpen(true);
  };
  const views: ReviewLink[] = [
    { view: "debrief", label: m.review_debrief() },
    ...(supportsCoaching(gameId) ? [{ view: "coaching" as const, label: m.review_coaching() }] : []),
    { view: "time-loss", label: m.review_consistency() },
    { view: "track", label: m.label_analyse(), keepsLaps: true, onOpen: () => openLapDialog(true) },
  ];

  const onAnalyse = pathname === analysePath;

  useDefaultLapSelection(routerIdle && onAnalyse, search.laps, displayedLapIds);

  if (!focusLap) {
    return (
      <>
        <ReviewOverviewSkeleton trackName={trackName} onBack={onBack} />
        {gameId === "iracing" && <IRacingIncidentReport sessionId={sessionId} />}
      </>
    );
  }

  return (
    <div data-session-review="" data-chat-open={chatOpen ? "" : undefined} className="group/review flex min-h-full">
      <div className="@container/workspace flex min-w-0 flex-1 flex-col">
        <SessionReviewHeader
          trackName={trackName} carName={carName} views={views} basePath={basePath} params={params} pathname={pathname} onBack={onBack}
          lapControls={onAnalyse ? { displayedLapCount: displayedLaps.length, focusLap, onSelectLaps: () => openLapDialog(false), onDrillIntoLap } : null}
          chat={AiChat ? { open: chatOpen, buttonRef: chatButtonRef, onToggle: () => (chatOpen ? closeChat() : setChatOpen(true)) } : null}
        />
        <SelectionAlerts loadFailed={aligned.isError} selectionInvalid={selectionInvalid} />
        <SessionReviewContext value={{ sessionId, sessionLabel, review, focusLap, basePath, params }}>
          <Outlet />
        </SessionReviewContext>
        <SessionLapSelectionDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          laps={laps}
          selectedLapIds={displayedLapIds}
          primaryLapId={primaryLapId}
          confirmLabel={openingAnalyse ? m.label_analyse() : undefined}
          onApply={({ lapIds, primaryLapId: nextPrimary }) =>
            void navigate({ to: "/$gameid/sessions/$sessionId/analyse/track", params, search: (previous: Record<string, unknown>) => ({ ...previous, laps: lapIds.join(","), primary: nextPrimary }) })
          }
        />
      </div>
      {AiChat && chatOpen && <SessionChat AiChat={AiChat} lapId={focusLap.id} trackId={focusLap.trackId} trackName={trackName} carName={carName ?? ""} onClose={closeChat} />}
    </div>
  );
}

export const withoutLapSelection = (search: Record<string, unknown>) => ({ ...search, laps: undefined, primary: undefined });

function useDefaultLapSelection(enabled: boolean, selectedLaps: string | undefined, displayedLapIds: number[]) {
  const navigate = useNavigate();
  // Navigating to "." while a view link is in flight would cancel it.
  useEffect(() => {
    if (!enabled || selectedLaps != null || displayedLapIds.length === 0) return;
    void navigate({ to: ".", replace: true, hash: true, search: (previous: Record<string, unknown>) => ({ ...previous, laps: displayedLapIds.join(","), primary: displayedLapIds[0] }) } as never);
  }, [enabled, displayedLapIds, navigate, selectedLaps]);
}

function SelectionAlerts({ loadFailed, selectionInvalid }: { loadFailed: boolean; selectionInvalid: boolean }) {
  if (!loadFailed && !selectionInvalid) return null;
  return (
    <p role="alert" className="mx-4 mt-3.5 rounded-app-card bg-app-card px-4.5 py-3 text-app-subtext text-status-danger @4xl/workspace:mx-7">
      {selectionInvalid ? m.review_selected_laps_session_error() : m.review_load_selected_laps_error()}
    </p>
  );
}

const PILL_CLASS = "h-[38px] !rounded-full border-transparent bg-app-card px-3.5 text-app-detail font-medium text-app-text hover:bg-app-card-raised hover:text-app-text";

interface LapControlsProps {
  displayedLapCount: number;
  focusLap: LapMeta;
  onSelectLaps: () => void;
  onDrillIntoLap: (lap: LapMeta) => void;
}

function LapControls({ displayedLapCount, focusLap, onSelectLaps, onDrillIntoLap }: LapControlsProps) {
  return (
    <div className="order-2 flex w-full min-w-0 flex-wrap items-center gap-2 @4xl/workspace:order-none @4xl/workspace:w-auto @4xl/workspace:shrink-0 @4xl/workspace:flex-nowrap">
      <Button variant="app-ghost" onClick={onSelectLaps} className={PILL_CLASS}>
        {m.review_selected_laps_primary({ count: displayedLapCount, lap: focusLap.lapNumber })}
        {!focusLap.isValid && <span className="ml-2 text-status-danger">{m.review_invalid_lap()}</span>}
      </Button>
      <Button variant="app-ghost" onClick={() => onDrillIntoLap(focusLap)} className={PILL_CLASS}>{m.review_replay_lap({ lap: focusLap.lapNumber })}</Button>
    </div>
  );
}

type ViewLinksProps = { views: ReviewLink[]; basePath: string; params: ReviewParams; pathname: string };

function ViewLinks({ views, basePath, params, pathname }: ViewLinksProps) {
  const navRef = useRef<HTMLElement>(null);
  // scrollIntoView would also scroll the page vertically.
  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector('[aria-current="page"]');
    if (!nav || !active) return;
    const navBox = nav.getBoundingClientRect();
    const activeBox = active.getBoundingClientRect();
    nav.scrollLeft += activeBox.left - navBox.left - (navBox.width - activeBox.width) / 2;
  }, [pathname]);
  return (
    <nav ref={navRef} aria-label={m.label_analyse()} className="order-1 flex w-fit max-w-full min-w-0 overflow-x-auto rounded-full bg-app-card p-[3px] @4xl/workspace:order-none">
      {views.map(({ view, label, keepsLaps, onOpen }) => {
        const active = pathname === `${basePath}/${view}`;
        return (
          <Link key={view} to={`/$gameid/sessions/$sessionId/analyse/${view}`} params={params} search={keepsLaps ? true : withoutLapSelection} activeOptions={{ exact: true, includeSearch: false }} aria-current={active ? "page" : undefined} aria-haspopup={onOpen ? "dialog" : undefined} onClick={(event) => {
            if (!onOpen || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onOpen();
          }} className={`flex h-8 shrink-0 items-center whitespace-nowrap rounded-full px-3 text-app-detail font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent @6xl/workspace:px-3.5 ${active ? "bg-app-selected text-app-text" : "text-app-text-secondary hover:text-app-text"}`}>
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

function SessionReviewHeader({ trackName, carName, lapControls, chat, onBack, ...links }: ViewLinksProps & {
  trackName: string;
  carName: string | undefined;
  lapControls: LapControlsProps | null;
  chat: { open: boolean; buttonRef: RefObject<HTMLButtonElement | null>; onToggle: () => void } | null;
  onBack: () => void;
}) {
  return (
    <header className="sticky top-0 z-30 flex flex-wrap items-center gap-x-3 gap-y-2.5 bg-app-bg px-4 pt-2.5 @4xl/workspace:flex-nowrap @4xl/workspace:px-7">
      <Button variant="app-ghost" size="icon" onClick={onBack} aria-label={m.review_back_to_sessions()} title={m.review_back_to_sessions()} className="size-[38px] !rounded-full bg-app-card text-app-text hover:bg-app-card-raised">
        <ArrowLeft aria-hidden="true" />
      </Button>
      <div className="flex min-w-0 flex-1 flex-col justify-center @6xl/workspace:flex-row @6xl/workspace:items-baseline @6xl/workspace:justify-start @6xl/workspace:gap-3.5">
        <h1 title={trackName} className="truncate text-app-title leading-tight font-semibold tracking-tight text-app-text @6xl/workspace:text-app-visualization-emphasis">{trackName}</h1>
        {carName && <span title={carName} className="truncate text-app-detail leading-tight text-app-text-muted @6xl/workspace:text-app-subtext">{carName}</span>}
      </div>
      <ViewLinks {...links} />
      {lapControls && <LapControls {...lapControls} />}
      {chat && (
        <Button ref={chat.buttonRef} variant="app-ghost" onClick={chat.onToggle} aria-expanded={chat.open} aria-controls={chat.open ? SESSION_CHAT_ID : undefined} className={`${PILL_CLASS} shrink-0 gap-2 aria-expanded:bg-app-selected`}>
          <Sparkles aria-hidden="true" />
          {m.ai_chat_title()}
        </Button>
      )}
    </header>
  );
}
