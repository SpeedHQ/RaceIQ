import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { Link, Outlet, useLocation, useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { supportsCoaching } from "./CoachingView";
import { ReviewOverviewSkeleton } from "./OverviewSkeleton";
import { SessionLapSelectionDialog } from "./SessionLapSelectionDialog";
import { type LapReview, useLapReview } from "./useLapReview";
import { IRacingIncidentReport } from "./IRacingIncidentReport";
import { useSessionRecapWithEvidence } from "@raceiq/client-platform/hooks/session-queries";
import { m } from "@raceiq/client-platform/messages";
import { getGameRoute } from "@raceiq/client-platform/stores/game";
import { Button } from "@raceiq/client-ui/button";

interface SessionReview {
  sessionId: number;
  sessionLabel: string;
  review: LapReview;
  focusLap: LapMeta;
  /** Parent path of the session's views. */
  basePath: string;
}

const SessionReviewContext = createContext<SessionReview | null>(null);

export function useSessionReview(): SessionReview {
  const value = useContext(SessionReviewContext);
  if (!value) throw new Error("Session review views must render inside SessionReviewLayout");
  return value;
}

/** `onOpen` replaces the plain navigation of an unmodified click. */
type ReviewLink = { path: string; label: string; keepsLaps?: boolean; onOpen?: () => void };

interface SessionReviewLayoutProps {
  gameId: GameId;
  sessionId: number;
  sessionLabel: string;
  trackName: string;
  laps: LapMeta[];
  onBack: () => void;
  onDrillIntoLap: (lap: LapMeta) => void;
}

/** Shared chrome for the session analyse routes: lap selection, view links and the selected laps' telemetry. */
export function SessionReviewLayout({ gameId, sessionId, sessionLabel, trackName, laps, onBack, onDrillIntoLap }: SessionReviewLayoutProps) {
  const carName = useSessionRecapWithEvidence(sessionId, gameId).data?.carName;
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { laps?: string };
  const pathname = useLocation({ select: (location) => location.pathname.replace(/\/$/, "") });
  const routerIdle = useRouterState({ select: (state) => state.status === "idle" });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [openingAnalyse, setOpeningAnalyse] = useState(false);
  const review = useLapReview({ gameId, laps, mode: "session" });
  const { displayedLaps, displayedLapIds, primaryLapId, selectionInvalid, focusLap, aligned } = review;
  const basePath = `${getGameRoute(gameId)}/sessions/${sessionId}/analyse`;
  const debriefPath = `${basePath}/debrief`;
  const analysePath = `${basePath}/track`;
  const openLapDialog = (thenAnalyse: boolean) => {
    setOpeningAnalyse(thenAnalyse);
    setDialogOpen(true);
  };
  const views: ReviewLink[] = [
    { path: debriefPath, label: m.review_debrief() },
    ...(supportsCoaching(gameId) ? [{ path: `${basePath}/coaching`, label: m.review_coaching() }] : []),
    { path: `${basePath}/time-loss`, label: m.time_loss_title() },
    { path: analysePath, label: m.label_analyse(), keepsLaps: true, onOpen: () => openLapDialog(true) },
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
    <div className="flex min-h-full flex-col">
      <SessionReviewToolbar trackName={trackName} carName={carName} displayedLapCount={displayedLaps.length} focusLap={focusLap} views={views} pathname={pathname} showLapControls={onAnalyse} onBack={onBack} onSelectLaps={() => openLapDialog(false)} onDrillIntoLap={onDrillIntoLap} />
      <SelectionAlerts loadFailed={aligned.isError} selectionInvalid={selectionInvalid} />
      <SessionReviewContext value={{ sessionId, sessionLabel, review, focusLap, basePath }}>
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
          void navigate({ to: openingAnalyse ? analysePath : ".", search: (previous: Record<string, unknown>) => ({ ...previous, laps: lapIds.join(","), primary: nextPrimary }) } as never)
        }
      />
    </div>
  );
}

const withoutLapSelection = (search: Record<string, unknown>) => ({ ...search, laps: undefined, primary: undefined });

function useDefaultLapSelection(enabled: boolean, selectedLaps: string | undefined, displayedLapIds: number[]) {
  const navigate = useNavigate();
  // Navigating to "." while a view link is in flight would cancel it.
  useEffect(() => {
    if (!enabled || selectedLaps != null || displayedLapIds.length === 0) return;
    void navigate({ to: ".", replace: true, hash: true, search: (previous: Record<string, unknown>) => ({ ...previous, laps: displayedLapIds.join(","), primary: displayedLapIds[0] }) } as never);
  }, [enabled, displayedLapIds, navigate, selectedLaps]);
}

function SelectionAlerts({ loadFailed, selectionInvalid }: { loadFailed: boolean; selectionInvalid: boolean }) {
  return (
    <>
      {loadFailed && !selectionInvalid && <p role="alert" className="border-b border-app-border px-4 py-2 text-sm text-status-danger">{m.review_load_selected_laps_error()}</p>}
      {selectionInvalid && <p role="alert" className="border-b border-app-border px-4 py-2 text-sm text-status-danger">{m.review_selected_laps_session_error()}</p>}
    </>
  );
}

function SessionReviewToolbar({ trackName, carName, displayedLapCount, focusLap, views, pathname, showLapControls, onBack, onSelectLaps, onDrillIntoLap }: {
  trackName: string;
  carName: string | undefined;
  displayedLapCount: number;
  focusLap: LapMeta;
  views: ReviewLink[];
  pathname: string;
  showLapControls: boolean;
  onBack: () => void;
  onSelectLaps: () => void;
  onDrillIntoLap: (lap: LapMeta) => void;
}) {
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
    <div className="sticky top-0 z-30 flex flex-wrap items-center gap-x-3 border-b border-app-border bg-app-bg px-3 @3xl/workspace:px-4 @4xl/workspace:min-h-12 @4xl/workspace:flex-nowrap">
      <Button variant="app-ghost" size="app-sm" onClick={onBack} className="my-2">{m.review_back_to_session()}</Button>
      <div className="min-w-32 flex-1 truncate text-app-subtext font-semibold text-app-text @4xl/workspace:flex-initial">
        {trackName}
        {carName && <span className="ml-2 text-app-label font-normal text-app-text-muted">{carName}</span>}
      </div>
      <nav ref={navRef} aria-label={m.label_analyse()} className="order-last flex w-full overflow-x-auto @4xl/workspace:order-none @4xl/workspace:w-auto @4xl/workspace:shrink-0 @4xl/workspace:self-stretch">
        {views.map(({ path, label, keepsLaps, onOpen }) => {
          const active = pathname === path;
          return (
            <Link key={path} to={path as never} search={(keepsLaps ? true : withoutLapSelection) as never} activeOptions={{ exact: true, includeSearch: false }} aria-current={active ? "page" : undefined} aria-haspopup={onOpen ? "dialog" : undefined} onClick={(event) => {
              if (!onOpen || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onOpen();
            }} className={`flex shrink-0 items-center whitespace-nowrap border-b-2 px-3 py-2 text-app-detail focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent ${active ? "border-app-accent text-app-accent" : "border-transparent text-app-text-muted hover:text-app-text"}`}>
              {label}
            </Link>
          );
        })}
      </nav>
      {showLapControls && (
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2 py-2">
          <Button variant="app-outline" size="app-sm" onClick={onSelectLaps}>
            {m.review_selected_laps_primary({ count: displayedLapCount, lap: focusLap.lapNumber })}
            {!focusLap.isValid && <span className="ml-2 text-status-danger">{m.review_invalid_lap()}</span>}
          </Button>
          <Button variant="app-primary" size="app-sm" onClick={() => onDrillIntoLap(focusLap)}>{m.review_replay_lap({ lap: focusLap.lapNumber })}</Button>
        </div>
      )}
    </div>
  );
}
