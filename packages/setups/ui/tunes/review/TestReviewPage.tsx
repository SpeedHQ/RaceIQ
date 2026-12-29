import { getGame } from "@raceiq/shared/games/registry"
import { DEFAULT_EXPERIMENT_FOCUS } from "@raceiq/shared/racing/experiments/focus";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";
import { TuneSetupChat } from "../TuneSetupChat";
import { mergeExperimentLaps } from "../experiment-laps";
import { ExperimentReviewDashboard, type PreviewChange } from "@raceiq/session-analyse/ui";
import type { ExperimentGameId } from "../../../contracts";
import { useLaps } from "@raceiq/client-platform/hooks/laps";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { isAiChatConfigured } from "@raceiq/client-platform/settings/is-ai-configured";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { Button } from "@raceiq/client-ui/button";
import { useExperiment, useExperimentVersions, useLineSpread } from "../../queries/experiments";

/**
 * TestReviewPage — the post-test review dashboard as its own route
 * (/<game>/experiments/<id>/review?versionId=5) rather than a tab inside the tuning
 * workspace. When `versionId` is present the reviewed laps are derived from it —
 * laps are stamped with their experiment_version_id server-side, so the set is fully
 * recoverable from the id and does NOT need to travel in the URL. `lapIds` is
 * an optional fallback for the transient live-stint review (no test node yet),
 * where the explicit list scopes the view to just the current run.
 */
export function TestReviewPage({ gameId, experimentId, lapIds, versionId }: { gameId: ExperimentGameId; experimentId: number; lapIds?: number[]; versionId?: number }) {
  const { view, tab = "consistency" } = useSearch({ strict: false }) as { view?: string; tab?: string };
  const lineSpread = useLineSpread(view === "track" && tab === "consistency" ? experimentId : null);
  const navigate = useNavigate();
  const { data: session, isLoading: sessionLoading, isError: sessionMissing } = useExperiment(experimentId);
  const { data: allLaps = [] } = useLaps();
  const liveLaps = useTelemetryStore((state) => state.sessionLaps);
  const tests = useExperimentVersions(experimentId);
  // Compact summary of whatever lap review is open in the dashboard below,
  // rebuilt by ExperimentReviewDashboard on every lap switch and piped into the
  // Setup Engineer chat so it "sees what the user sees".
  const [lapReviewContext, setLapReviewContext] = useState<string | null>(null);
  const { displaySettings } = useSettings();
  const [composerText, setComposerText] = useState<{ id: string; text: string } | null>(null);
  const clearComposerText = useCallback(() => setComposerText(null), []);
  const requestPreview = (change: PreviewChange) => setComposerText({ id: crypto.randomUUID(), text: m.causes_preview_message(change) });

  // Prefer deriving the reviewed laps from the test id (URL-clean path). Fall
  // back to the explicit lapIds list only when no versionId is given (live stint).
  const lapPool = useMemo(() => mergeExperimentLaps(allLaps, liveLaps, experimentId), [allLaps, liveLaps, experimentId]);
  const laps = useMemo(() => {
    const selected = versionId != null ? lapPool.filter((l) => l.experimentVersionId === versionId) : lapPool.filter((l) => (lapIds ?? []).includes(l.id));
    return [...selected].sort((a, b) => a.sessionId - b.sessionId || a.lapNumber - b.lapNumber);
  }, [lapPool, lapIds, versionId]);

  const activeTest = tests.data?.find((t) => t.id === versionId) ?? tests.data?.find((t) => t.id === session?.headVersionId) ?? undefined;

  const backToWorkspace = () =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    navigate({ to: `/${getGame(gameId).routePrefix}/experiments/${experimentId}` } as any);

  const backToExperimentList = () =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    navigate({ to: `/${getGame(gameId).routePrefix}/experiments` } as any);

  // Session no longer exists (deleted, or its row was lost in a DB reset while
  // its laps survived — see the orphaned-stamp sweep in packages/db/index.ts).
  // Show a clean dead-end instead of a dashboard wired to a 404'ing session.
  if (sessionLoading) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 p-12 text-center">
        <div className="text-lg font-semibold text-app-text">{m.review_loading_experiment()}</div>
      </div>
    );
  }
  if (sessionMissing || !session) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 p-12 text-center">
        <div role="alert" className="text-lg font-semibold text-app-text">
          {m.review_experiment_not_found()}
        </div>
        <div className="text-sm text-app-text-muted max-w-md">
          {m.review_experiment_deleted_detail({ id: experimentId })}
        </div>
        <Button variant="app-primary" size="app-md" onClick={backToExperimentList} className="mt-2">
          {m.review_back_to_experiments()}
        </Button>
      </div>
    );
  }

  if (gameId === "f1-2025") {
    return (
      <div role="alert" className="p-8 text-sm text-app-text-muted">
        {m.review_unavailable_for_game()}
      </div>
    );
  }

  const focus = session.focus ?? DEFAULT_EXPERIMENT_FOCUS;
  // Only the Setup Engineer can preview a change; the driver coach has no such tool.
  const canPreview = focus === "car" && isAiChatConfigured(displaySettings);

  return (
    // Single page scroll: the app shell's outlet wrapper is the only scroll
    // container. This page just flows — the dashboard grows to its content and
    // the chat column is sticky so it stays put while the page scrolls.
    <div className="flex flex-col p-3 gap-3">
      {/* Same two-column shape as the workspace: review dashboard left, the
          persistent Setup Engineer chat right — the chat is never hidden.
          `items-start` lets the sticky chat column pin instead of stretching. */}
      <div className="grid grid-cols-1 items-start gap-3 @5xl/workspace:grid-cols-[1fr_360px]">
        <div className="border border-app-border rounded-lg">
          <ExperimentReviewDashboard
            gameId={gameId}
            laps={laps}
            trackName={session?.trackName ?? undefined}
            onBack={backToWorkspace}
            test={activeTest}
            lineSpread={lineSpread.data}
            onOpenLapContextChange={setLapReviewContext}
            onPreviewChange={canPreview ? requestPreview : undefined}
          />
        </div>
        {/* Sticky, viewport-tall chat: pins under the app header (top-0 of the
            scroll container) and scrolls its own message list internally. */}
        <div className="flex h-[70vh] flex-col overflow-hidden rounded-lg border border-app-border @5xl/workspace:sticky @5xl/workspace:top-0 @5xl/workspace:h-[calc(100vh-5.5rem)]">
          <div className="shrink-0 px-3 py-2 border-b border-app-border flex items-center justify-between">
            {/* Named after the experiment's current focus, same as the
                workspace panel — one agent, two modes. */}
            <span className="text-xs font-semibold text-app-text-muted uppercase tracking-wider">{focus === "driver" ? m.experiment_focus_driver_agent_label() : m.experiment_focus_car_agent_label()}</span>
            <Button variant="app-primary" size="app-sm" onClick={backToWorkspace}>
              {m.review_session()}
            </Button>
          </div>
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <TuneSetupChat keyTerms={[session.trackName, session.carName]} sessionId={experimentId} headVersionId={session?.headVersionId ?? null} extendedContext={lapReviewContext} composerText={composerText} onComposerTextUsed={clearComposerText} />
          </div>
        </div>
      </div>
    </div>
  );
}
