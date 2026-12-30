import { getGame } from "@raceiq/shared/games/registry"
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { type ComponentProps, createContext, useCallback, useContext, useMemo, useState } from "react";
import { TuneSetupChat } from "../TuneSetupChat";
import { mergeExperimentLaps } from "../experiment-laps";
import { ExperimentReviewDashboard, type PreviewChange } from "@raceiq/session-analyse/ui";
import { DEFAULT_EXPERIMENT_FOCUS } from "@raceiq/shared/racing/experiments/focus";
import type { Experiment, ExperimentGameId, ExperimentVersion } from "../../../contracts";
import { useLaps } from "@raceiq/client-platform/hooks/laps";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { isAiChatConfigured } from "@raceiq/client-platform/settings/is-ai-configured";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { Button } from "@raceiq/client-ui/button";
import { useExperiment, useExperimentArmComparison, useExperimentVersionSummary, useExperimentVersions, useLineSpread } from "../../queries/experiments";

interface ReviewChat {
  session: Experiment;
  /** What the review shows, so the chat sees what the user sees. */
  lapContext: string | null;
  openVersion: ExperimentVersion | undefined;
  /** Set when the experiment works on another version than the open one. */
  activeVersion: ExperimentVersion | undefined;
  composerText: ComponentProps<typeof TuneSetupChat>["composerText"];
  clearComposerText: () => void;
}

const ReviewChatContext = createContext<ReviewChat | null>(null);

/** The experiment's own chat beside the review. It reads its input from context, so it keeps its thread while the open lap changes. */
function ReviewAiChat() {
  const chat = useContext(ReviewChatContext);
  if (!chat) return null;
  const { session, lapContext, openVersion, activeVersion, composerText, clearComposerText } = chat;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {openVersion && activeVersion && <p className="mb-2 shrink-0 rounded-2xl bg-app-card px-3.5 py-2.5 text-app-detail text-app-text-secondary">{m.review_chat_other_version({ open: openVersion.label, active: activeVersion.label })}</p>}
      <TuneSetupChat keyTerms={[session.trackName, session.carName]} sessionId={session.id} headVersionId={session.headVersionId} extendedContext={lapContext} composerText={composerText} onComposerTextUsed={clearComposerText} />
    </div>
  );
}

const NO_LAPS: LapMeta[] = [];

const inDrivingOrder = (laps: LapMeta[]) => [...laps].sort((a, b) => a.sessionId - b.sessionId || a.lapNumber - b.lapNumber);

function sharedVersionId(laps: readonly LapMeta[]) {
  const firstVersionId = laps[0]?.experimentVersionId;
  return laps.every((lap) => lap.experimentVersionId === firstVersionId) ? firstVersionId : null;
}

function useReviewedVersion(experimentId: number, versions: ExperimentVersion[] | undefined, lapPool: LapMeta[], versionId: number | undefined, lapIds: number[] | undefined) {
  const laps = useMemo(
    () => inDrivingOrder(lapPool.filter((lap) => (versionId != null ? lap.experimentVersionId === versionId : (lapIds ?? []).includes(lap.id)))),
    [lapPool, lapIds, versionId],
  );
  const openVersionId = versionId ?? sharedVersionId(laps);
  const openVersion = versions?.find((version) => version.id === openVersionId);
  const parent = versions?.find((version) => version.id === openVersion?.parentVersionId);
  const summary = useExperimentVersionSummary(experimentId, openVersion?.id).data;
  const parentSummary = useExperimentVersionSummary(experimentId, parent?.id).data;
  const significance = useExperimentArmComparison(experimentId, parent?.id, openVersion?.id).data?.significance;
  const baseline = useMemo(
    () => parent && { version: parent.version, label: parent.label, laps: inDrivingOrder(lapPool.filter((lap) => lap.experimentVersionId === parent.id)), summary: parentSummary, significance },
    [parent, lapPool, parentSummary, significance],
  );
  return { laps, openVersion, summary, baseline };
}

/**
 * The review of one experiment version at its own address (/<game>/experiments/<id>/review?versionId=5).
 * Laps carry their version id, so `versionId` alone names them. `lapIds` lists the laps of a live run
 * that has no version yet.
 */
export function TestReviewPage({ gameId, experimentId, lapIds, versionId }: { gameId: ExperimentGameId; experimentId: number; lapIds?: number[]; versionId?: number }) {
  const { view, tab = "consistency" } = useSearch({ strict: false }) as { view?: string; tab?: string };
  const lineSpread = useLineSpread(view === "track" && tab === "consistency" ? experimentId : null);
  const navigate = useNavigate();
  const { data: session, isLoading: sessionLoading, isError: sessionMissing } = useExperiment(experimentId);
  const { data: allLaps = NO_LAPS, isLoading: lapsLoading } = useLaps();
  const liveLaps = useTelemetryStore((state) => state.sessionLaps);
  const versions = useExperimentVersions(experimentId).data;
  const [lapContext, setLapContext] = useState<string | null>(null);
  const { displaySettings } = useSettings();
  const [composerText, setComposerText] = useState<{ id: string; text: string } | null>(null);
  const clearComposerText = useCallback(() => setComposerText(null), []);

  const lapPool = useMemo(() => mergeExperimentLaps(allLaps, liveLaps, experimentId), [allLaps, liveLaps, experimentId]);
  const { laps, openVersion, summary, baseline } = useReviewedVersion(experimentId, versions, lapPool, versionId, lapIds);
  const headVersion = versions?.find((version) => version.id === session?.headVersionId);
  const activeVersion = openVersion && headVersion?.id !== openVersion.id ? headVersion : undefined;

  const backToWorkspace = () =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    navigate({ to: `/${getGame(gameId).routePrefix}/experiments/${experimentId}` } as any);

  const backToExperimentList = () =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    navigate({ to: `/${getGame(gameId).routePrefix}/experiments` } as any);

  // Session no longer exists (deleted, or its row was lost in a DB reset while
  // its laps survived — see the orphaned-stamp sweep in packages/db/index.ts).
  // Show a clean dead-end instead of a dashboard wired to a 404'ing session.
  if (sessionLoading || lapsLoading) {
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

  const canPreview = (session.focus ?? DEFAULT_EXPERIMENT_FOCUS) === "car" && isAiChatConfigured(displaySettings);
  const requestPreview = (change: PreviewChange) => setComposerText({ id: crypto.randomUUID(), text: m.causes_preview_message(change) });

  return (
    <ReviewChatContext value={{ session, lapContext, openVersion, activeVersion, composerText, clearComposerText }}>
      <ExperimentReviewDashboard
        gameId={gameId}
        experimentName={session.name}
        trackName={session.trackName ?? undefined}
        carName={session.carName ?? undefined}
        laps={laps}
        onBack={backToWorkspace}
        test={openVersion}
        summary={summary}
        baseline={baseline}
        activeVersion={activeVersion}
        lineSpread={lineSpread.data}
        AiChat={ReviewAiChat}
        onOpenLapContextChange={setLapContext}
        onPreviewChange={canPreview ? requestPreview : undefined}
      />
    </ReviewChatContext>
  );
}
