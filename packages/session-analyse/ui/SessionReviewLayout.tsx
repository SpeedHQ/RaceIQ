import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { Link, Outlet, useLocation, useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import { createContext, useContext, useEffect, useState } from "react";
import { supportsCoaching } from "./CoachingView";
import { useSessionAnalyseHost } from "./host";
import { ReviewOverviewSkeleton } from "./OverviewSkeleton";
import { SessionLapSelectionDialog } from "./SessionLapSelectionDialog";
import { type LapReview, useLapReview } from "./useLapReview";

interface SessionReview {
  sessionId: number;
  sessionLabel: string;
  review: LapReview;
  focusLap: LapMeta;
  /** Path of the session's debrief; the other views are its children. */
  basePath: string;
}

const SessionReviewContext = createContext<SessionReview | null>(null);

export function useSessionReview(): SessionReview {
  const value = useContext(SessionReviewContext);
  if (!value) throw new Error("Session review views must render inside SessionReviewLayout");
  return value;
}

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
  const { m, IRacingIncidentReport, getGameRoute } = useSessionAnalyseHost();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { laps?: string };
  const pathname = useLocation({ select: (location) => location.pathname.replace(/\/$/, "") });
  const routerIdle = useRouterState({ select: (state) => state.status === "idle" });
  const [dialogOpen, setDialogOpen] = useState(false);
  const review = useLapReview({ gameId, laps, mode: "session" });
  const { displayedLaps, displayedLapIds, primaryLapId, selectionInvalid, focusLap, aligned } = review;
  const basePath = `${getGameRoute(gameId)}/sessions/${sessionId}/analyse`;
  const views = [
    { path: basePath, label: m.review_debrief() },
    { path: `${basePath}/overview`, label: m.review_overview() },
    { path: `${basePath}/issues`, label: m.review_issues() },
    { path: `${basePath}/track`, label: m.label_analyse() },
    ...(supportsCoaching(gameId) ? [{ path: `${basePath}/coaching`, label: m.review_coaching() }] : []),
  ];

  useDefaultLapSelection(routerIdle, search.laps, displayedLapIds);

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
      <SessionReviewToolbar displayedLapCount={displayedLaps.length} focusLap={focusLap} views={views} pathname={pathname} isDebrief={pathname === basePath} onBack={onBack} onSelectLaps={() => setDialogOpen(true)} onDrillIntoLap={onDrillIntoLap} />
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
        onApply={({ lapIds, primaryLapId: nextPrimary }) =>
          void navigate({ to: ".", search: (previous: Record<string, unknown>) => ({ ...previous, laps: lapIds.join(","), primary: nextPrimary }) } as never)
        }
      />
    </div>
  );
}

function useDefaultLapSelection(routerIdle: boolean, selectedLaps: string | undefined, displayedLapIds: number[]) {
  const navigate = useNavigate();
  // Navigating to "." while a view link is in flight would cancel it.
  useEffect(() => {
    if (!routerIdle || selectedLaps != null || displayedLapIds.length === 0) return;
    void navigate({ to: ".", replace: true, hash: true, search: (previous: Record<string, unknown>) => ({ ...previous, laps: displayedLapIds.join(","), primary: displayedLapIds[0] }) } as never);
  }, [routerIdle, displayedLapIds, navigate, selectedLaps]);
}

function SelectionAlerts({ loadFailed, selectionInvalid }: { loadFailed: boolean; selectionInvalid: boolean }) {
  const { m } = useSessionAnalyseHost();
  return (
    <>
      {loadFailed && !selectionInvalid && <p role="alert" className="border-b border-app-border px-4 py-2 text-sm text-status-danger">{m.review_load_selected_laps_error()}</p>}
      {selectionInvalid && <p role="alert" className="border-b border-app-border px-4 py-2 text-sm text-status-danger">{m.review_selected_laps_session_error()}</p>}
    </>
  );
}

function SessionReviewToolbar({ displayedLapCount, focusLap, views, pathname, isDebrief, onBack, onSelectLaps, onDrillIntoLap }: {
  displayedLapCount: number;
  focusLap: LapMeta;
  views: { path: string; label: string }[];
  pathname: string;
  isDebrief: boolean;
  onBack: () => void;
  onSelectLaps: () => void;
  onDrillIntoLap: (lap: LapMeta) => void;
}) {
  const { m, Button } = useSessionAnalyseHost();
  return (
    <div className="sticky top-0 z-30 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-app-border bg-app-bg px-4 py-2.5">
      <Button variant="app-outline" size="app-sm" onClick={onBack}>{m.review_back_to_session()}</Button>
      {!isDebrief && (
        <Button variant="app-outline" size="app-sm" onClick={onSelectLaps}>
          {m.review_selected_laps_primary({ count: displayedLapCount, lap: focusLap.lapNumber })}
        </Button>
      )}
      <Button variant="app-primary" size="app-sm" onClick={() => onDrillIntoLap(focusLap)}>{m.analyse_lap_button({ lap: focusLap.lapNumber })}</Button>
      {!isDebrief && <span className={`text-sm ${focusLap.isValid ? "text-status-success" : "text-status-danger"}`} title={focusLap.isValid ? m.review_valid_lap() : m.review_invalid_lap()}>{focusLap.isValid ? "✓" : "!"}</span>}
      <nav aria-label={m.label_analyse()} className="ml-auto flex flex-wrap gap-1">
        {views.map(({ path, label }) => {
          const active = pathname === path;
          return (
            <Link key={path} to={path as never} search={true as never} aria-current={active ? "page" : undefined} className={`inline-flex h-7 items-center rounded border px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-app-accent ${active ? "border-app-accent bg-app-accent/10 text-app-accent" : "border-app-border text-app-text-muted hover:text-app-text"}`}>
              {label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
