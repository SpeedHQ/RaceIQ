import { getGame } from "@raceiq/shared/games/registry"
import { useNavigate } from "@tanstack/react-router";
import { type ComponentType, type ReactNode, useEffect, useRef, useState } from "react";
import { AddBaseModal } from "./AddBaseModal";
import { LmuAddBaseModal } from "./LmuAddBaseModal";
import { BackButton } from "./BackButton";
import { ArmComparisonPanel } from "./experiment/ArmComparisonPanel";
import { VersionGraph } from "./experiment/VersionGraph";
import { FocusSwitcher } from "./FocusSwitcher";
import { HistoryPanel } from "./HistoryPanel";
import { ImportLapsModal } from "./ImportLapsModal";
import { LiveTestDashboard } from "./LiveTestDashboard";
import type { TrackPanelProps } from "./track-panel";
import { TuneSetupChat } from "./TuneSetupChat";
import { ExperimentGuideModal } from "./ExperimentGuideModal";
import { ChangedSetups } from "./run/ChangedSetups";
import { RunPanel } from "./run/RunPanel";
import { SetupChecklist } from "./start/SetupChecklist";
import { type ExperimentStats, useExperimentStats } from "./useExperimentStats";
import type { Experiment, ExperimentGameId, ExperimentVersion } from "../../contracts";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useAccCarName, useResolveNames } from "@raceiq/client-platform/hooks/catalog-queries";
import { useLaps } from "@raceiq/client-platform/hooks/laps";
import { m } from "@raceiq/client-platform/messages";
import { type TelemetryState, useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { Button } from "@raceiq/client-ui/button";
import { PanelSectionHeader } from "@raceiq/client-ui/panel-section-header";
import { useAddBase, useCaptureSetup, useExperiment, useExperimentLapMetrics, useExperimentVersions, useStartExperimentRun } from "../queries/experiments";

/**
 * ExperimentWorkspace — the live-first workspace that opens *inside* a tuning
 * session (?experiment=<id>). The driver runs stints, the right panel
 * summarises the current stint as laps arrive, and Save & recommend runs the
 * deterministic autotune over the fastest valid lap, writes the next setup
 * version, and records it as a new tuning test (plan §1, Phase B).
 *
 * Per-lap fuel/lap and tyre wear (and the session Fuel/lap card) are real
 * server-derived numbers (Phase C, useExperimentLapMetrics) — wear is the
 * worst-tyre % worn per lap, from the game's tyre-wear channel. The spun flag is
 * omitted (parity Phase 2 spin detection). The right panel's setup chat
 * (TuneSetupChat) is a tool-using Setup Engineer agent
 * (docs/architecture/setup-engineer.md) — it reads the current setup and
 * symptoms itself via tools and calls apply_changes when the driver confirms,
 * so this component no longer drives a separate generate-from-chat mutation.
 */
export function ExperimentWorkspace({ TrackPanel, gameId, experimentId }: { TrackPanel: ComponentType<TrackPanelProps>; gameId: ExperimentGameId; experimentId: number }) {
  const navigate = useNavigate();
  const [showAddBase, setShowAddBase] = useState(false);
  const [showImportLaps, setShowImportLaps] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const { data: session, isLoading: loadingSession, isError: sessionError } = useExperiment(experimentId);
  const { data: tests = [], isError: versionsError, isLoading: loadingVersions } = useExperimentVersions(experimentId);
  const addBase = useAddBase();
  const captureSetup = useCaptureSetup();
  const startRun = useStartExperimentRun();
  const chatRef = useRef<HTMLDivElement>(null);
  const { data: lapMetrics = [] } = useExperimentLapMetrics(experimentId);
  const accCarName = useAccCarName();
  const { data: allLaps = [] } = useLaps();
  const liveSessionLaps = useTelemetryStore((s) => s.sessionLaps);
  const livePit = useTelemetryStore((s) => s.pit);

  useMissingBaseRepair(session, tests, loadingVersions, addBase);

  const { carLabel, trackLabel } = useSessionLabels(gameId, session, accCarName);

  const stats = useExperimentStats({ allLaps, liveSessionLaps, lapMetrics, tests, experimentId });

  const [testPhase, setTestPhase] = useState<"idle" | "live">("idle");
  const [guideOpen, setGuideOpen] = useState(false);

  const routePrefix = getGame(gameId).routePrefix;
  const clearSession = () =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    navigate({ to: `/${routePrefix}/experiments` } as any);

  const openReview = (versionId: number) => {
    setTestPhase("idle");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    navigate({ to: `/${routePrefix}/experiments/${experimentId}/review`, search: { versionId } } as any);
  };
  const reviewLiveLaps = () => {
    const lapIds = liveSessionLaps.map((l) => l.id);
    setTestPhase("idle");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    navigate({ to: `/${routePrefix}/experiments/${experimentId}/review`, search: { laps: lapIds.join(",") } } as any);
  };

  if (loadingSession || sessionError || !session) return <WorkspaceNotice loading={loadingSession} failed={sessionError} onBack={clearSession} />;

  const subtitle = [carLabel, trackLabel].filter(Boolean).join(" · ");
  const { hasBase, needsBase, showChecklist } = setupBaseState(gameId, session, tests, loadingVersions);

  return (
    <div className="h-full flex flex-col overflow-y-auto @5xl/workspace:overflow-hidden p-3 gap-3">
      <WorkspaceHeader session={session} onOpenGuide={() => setGuideOpen(true)} />
      {subtitle && <div className="mt-0.5 text-app-subtext text-app-text-muted">{subtitle}</div>}
      {guideOpen && <ExperimentGuideModal onClose={() => setGuideOpen(false)} />}

      {!loadingVersions && (
        <RunPanel
          key={session.id}
          experiment={session}
          head={tests.find((t) => t.id === session.headVersionId) ?? null}
          estimatedLapSec={stats.lapTimes.best}
          awaitingBase={showChecklist}
          hasBase={hasBase}
          start={startRun}
          onReview={openReview}
          onNextChange={() => {
            setTestPhase("idle");
            requestAnimationFrame(() => chatRef.current?.querySelector<HTMLElement>("textarea, input")?.focus());
          }}
          onOpenExperiment={(runGameId, id) =>
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            navigate({ to: `/${getGame(runGameId as ExperimentGameId).routePrefix}/experiments/${id}` } as any)
          }
        />
      )}
      {gameId !== "f1-2025" && <ChangedSetups experimentId={session.id} versions={tests} />}

      {/* Main row fills the remaining height. Left column scrolls; the right
          panel (Recommend + chat) is permanent and full-height. */}
      {/* Chat column is hidden during a live test — the live dashboard gets the
          full width; chat returns on the review page / idle workspace. */}
      <div className={`min-h-[36rem] flex-none @5xl/workspace:min-h-0 @5xl/workspace:flex-1 grid grid-cols-1 gap-3 ${testPhase === "live" ? "" : "@5xl/workspace:grid-cols-[1fr_360px]"}`}>
        {/* Left: tune-tests table normally; the live dashboard takes over the
            panel while a test is running. Review moved to its own route
            (…/review) — no tab switcher. */}
        <div className="flex flex-col border border-app-border rounded-lg overflow-hidden @5xl/workspace:min-h-0">
          <div className="flex-1 @5xl/workspace:min-h-0 @5xl/workspace:overflow-y-auto">
            {testPhase === "idle" ? (
              <>
                {showChecklist ? (
                  <SetupChecklist
                    experiment={session}
                    onAdded={() => setTestPhase("idle")}
                    onDriveWithoutBase={() => startRun.mutate({ experimentId: session.id })}
                  />
                ) : (
                  <SessionOverview stats={stats} versionsError={versionsError} />
                )}
                <VersionTree gameId={gameId} session={session} tests={tests} stats={stats} onOpenReview={openReview} onAddBase={() => setShowAddBase(true)} onImportLaps={() => setShowImportLaps(true)} onShowHistory={() => setShowHistory(true)} captureSetup={captureSetup} />
                <WorkspaceDialogs
                  gameId={gameId}
                  session={session}
                  tests={tests}
                  showAddBase={showAddBase}
                  showImportLaps={showImportLaps}
                  showHistory={showHistory}
                  onCloseAddBase={() => setShowAddBase(false)}
                  onCloseImportLaps={() => setShowImportLaps(false)}
                  onCloseHistory={() => setShowHistory(false)}
                />
              </>
            ) : (
              <div className="h-full flex flex-col min-h-0">
                <LiveStintStrip lapsDone={liveSessionLaps.length} lapTarget={session.lapTarget} lapTimes={stats.liveTimes} pit={livePit} onReview={reviewLiveLaps} onClose={() => setTestPhase("idle")} />
                <div className="flex-1 min-h-0 p-2">
                  <LiveTestDashboard TrackPanel={TrackPanel} gameId={gameId} trackId={session.trackId ?? null} />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: the Setup Engineer chat, full height. Recommending/applying a
            setup happens inside the conversation — the driver asks the agent to
            generate and it calls apply_changes itself (no separate buttons).
            Hidden during a live test — the live dashboard gets the full width. */}
        {testPhase === "idle" && (
          <EngineerPanel focus={session.focus} needsBase={needsBase} onOpenDashboard={() => setTestPhase("live")} onAddBase={() => setShowAddBase(true)}>
            <div ref={chatRef} className="flex-1 min-h-0 flex flex-col overflow-hidden p-2">
              <TuneSetupChat keyTerms={[trackLabel, carLabel]} sessionId={session.id} headVersionId={session.headVersionId ?? null} />
            </div>
          </EngineerPanel>
        )}
      </div>
    </div>
  );
}

/** A setup-backed session must always expose its selected file as v1. Older
 *  sessions and interrupted creates can leave the session row ahead of its
 *  version row; repair that invariant before rendering an empty graph. */
function useMissingBaseRepair(session: Experiment | undefined, tests: ExperimentVersion[], loadingVersions: boolean, addBase: ReturnType<typeof useAddBase>) {
  const seededSession = useRef<number | null>(null);
  useEffect(() => {
    if (loadingVersions || !session?.baseSetupPath || tests.length > 0 || seededSession.current === session.id) return;
    seededSession.current = session.id;
    addBase.mutate({
      sessionId: session.id,
      setupPath: session.baseSetupPath,
      label: "v1",
      setHead: true,
    });
  }, [addBase, loadingVersions, session, tests.length]);
}

/** Setup-file-seeded sessions carry car and track names; the catalog names older rows by their IDs. */
function useSessionLabels(gameId: ExperimentGameId, session: Experiment | undefined, accCarName: ReturnType<typeof useAccCarName>) {
  const { carName, carId, trackName, trackId }: Partial<Experiment> = session ?? {};
  const { data: names } = useResolveNames(trackId != null ? [trackId] : [], carId != null ? [carId] : []);
  const car = savedOrCatalogName(carName, carId, names?.carNames);
  const track = savedOrCatalogName(trackName, trackId, names?.trackNames);
  return { carLabel: gameId === "acc" ? accCarName(car) : car, trackLabel: friendlyTrackName(track) };
}

function setupBaseState(gameId: ExperimentGameId, session: Experiment, tests: ExperimentVersion[], loadingVersions: boolean) {
  const hasBase = session.baseSetupPath != null || tests.some((t) => t.kind === "setup" && t.setupPath != null);
  const needsBase = gameId !== "f1-2025" && !loadingVersions && !hasBase;
  return { hasBase, needsBase, showChecklist: needsBase && gameId !== "lmu" && session.focus === "car" };
}

function savedOrCatalogName(savedName: string | null | undefined, id: string | null | undefined, catalogNames: Record<string, string> | undefined): string | null {
  return savedName ?? (id != null ? catalogNames?.[id] : undefined) ?? null;
}

/** A saved track name can be a raw folder slug (e.g. "brands_hatch"); title-case those. */
function friendlyTrackName(name: string | null): string | null {
  if (!name || !/^[a-z0-9_-]+$/.test(name)) return name;
  return name.replace(/[_-]+/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function orDash(value: number | null, format: (value: number) => string): string {
  return value != null ? format(value) : "—";
}

const formatFuel = (litres: number) => `${litres.toFixed(2)} L`;

function noticeText(loading: boolean, failed: boolean): string {
  if (loading) return m.tunes_loading_experiment();
  return failed ? m.tunes_load_experiment_error() : m.tunes_experiment_not_found();
}

function WorkspaceNotice({ loading, failed, onBack }: { loading: boolean; failed: boolean; onBack: () => void }) {
  return (
    <div className="flex-1 p-3">
      <BackButton onClick={onBack} className="mb-3" />
      <div role={failed ? "alert" : undefined} className={`text-sm mt-3 ${failed ? "text-status-danger" : "text-app-text-dim"}`}>
        {noticeText(loading, failed)}
      </div>
    </div>
  );
}

function WorkspaceHeader({ session, onOpenGuide }: { session: Experiment; onOpenGuide: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-app-title font-semibold text-app-text">
        <span className="text-app-text-muted font-mono mr-2">#{session.seq}</span>
        {session.name}
      </h1>
      <div className="flex items-center gap-2">
        <Button variant="app-outline" size="app-sm" onClick={onOpenGuide}>
          Guide
        </Button>
        <FocusSwitcher experimentId={session.id} focus={session.focus} />
      </div>
    </div>
  );
}

/** Session overview — always rendered as placeholders ("—") so the row layout
 *  doesn't jump once laps start landing. */
function SessionOverview({ stats, versionsError }: { stats: ExperimentStats; versionsError: boolean }) {
  const { lapCount, lapTimes, bestTest, driveTime, avgFuel } = stats;
  return (
    <div className="grid grid-cols-2 @3xl/workspace:grid-cols-3 @5xl/workspace:grid-cols-6 gap-2 p-2 border-b border-app-border">
      <StatCard label={m.tunes_laps_heading()} value={String(lapCount)} />
      <StatCard label={m.tunes_best_lap()} value={orDash(lapTimes.best, formatLapTime)} />
      <StatCard label={m.tunes_best_setup()} value={bestTest ? `${bestTest.test.label} · ${formatLapTime(bestTest.lapTime)}` : "—"} />
      <StatCard label={m.tunes_average_valid_lap()} value={orDash(lapTimes.average, formatLapTime)} />
      <StatCard label={m.tunes_drive_time()} value={driveTime > 0 ? formatDuration(driveTime) : "—"} />
      <StatCard label={m.tunes_fuel_per_lap()} value={orDash(avgFuel, formatFuel)} />
      {/* Tyre deg card omitted — ACC/AC-Evo expose no genuine tyre-wear channel. */}
      {versionsError && (
        <div role="alert" className="mx-2 mt-2 rounded border border-status-danger/40 bg-status-danger/10 px-2 py-1 text-app-compact text-status-danger">
          {m.tunes_load_version_history_error()}
        </div>
      )}
    </div>
  );
}

function VersionTree({ gameId, session, tests, stats, captureSetup, onOpenReview, onAddBase, onImportLaps, onShowHistory }: {
  gameId: ExperimentGameId;
  session: Experiment;
  tests: ExperimentVersion[];
  stats: ExperimentStats;
  captureSetup: ReturnType<typeof useCaptureSetup>;
  onOpenReview: (versionId: number) => void;
  onAddBase: () => void;
  onImportLaps: () => void;
  onShowHistory: () => void;
}) {
  return (
    <>
      <div className="flex items-center justify-between px-2 pt-2 flex-wrap gap-1">
        <span className="text-app-caption uppercase tracking-wider text-app-text-muted">{m.tunes_version_tree()}</span>
        <div className="flex items-center gap-2">
          <Button variant="app-outline" size="app-sm" onClick={onImportLaps}>
            {m.tunes_add_laps_from_history()}
          </Button>
          {gameId !== "f1-2025" ? (
            <Button variant="app-outline" size="app-sm" onClick={onAddBase}>
              {m.tunes_add_base_title()}
            </Button>
          ) : (
            <Button variant="app-outline" size="app-sm" disabled={captureSetup.isPending} onClick={() => captureSetup.mutate(session.id)}>
              {captureSetup.isPending ? m.tunes_capturing_setup() : m.tunes_capture_setup()}
            </Button>
          )}
          <Button variant="app-outline" size="app-sm" onClick={onShowHistory}>
            {m.tunes_history()}
          </Button>
        </div>
      </div>
      <VersionGraph
        sessionId={session.id}
        gameId={gameId}
        tests={tests}
        headVersionId={session.headVersionId ?? null}
        lapsByTest={stats.lapsByTest}
        metricsById={stats.metricsById}
        onOpenReview={(t) => onOpenReview(t.id)}
      />
      {captureSetup.isError && (
        <div role="alert" className="mx-2 mt-2 rounded border border-status-danger/40 bg-status-danger/10 px-2 py-1 text-app-compact text-status-danger">
          {captureSetup.error?.message || m.tunes_capture_setup_error()}
        </div>
      )}
      {tests.length >= 2 && <ArmComparisonPanel sessionId={session.id} tests={tests} />}
    </>
  );
}

function EngineerPanel({ focus, needsBase, onOpenDashboard, onAddBase, children }: { focus: Experiment["focus"]; needsBase: boolean; onOpenDashboard: () => void; onAddBase: () => void; children: ReactNode }) {
  return (
    <div className="min-h-0 flex flex-col border border-app-border rounded-lg overflow-hidden">
      <div className="shrink-0 border-b border-app-border px-2 py-1.5">
        <PanelSectionHeader title={focus === "driver" ? m.experiment_focus_driver_agent_label() : m.experiment_focus_car_agent_label()}>
          <Button variant="app-primary" size="app-sm" onClick={onOpenDashboard}>
            {m.nav_dashboard()}
          </Button>
        </PanelSectionHeader>
      </div>
      {needsBase && (
        <div className="shrink-0 space-y-2 border-b border-app-border p-2">
          <p className="text-app-compact text-app-text-dim">{m.experiment_engineer_no_base()}</p>
          <Button variant="app-outline" size="app-sm" onClick={onAddBase}>
            {m.experiment_engineer_add_setup()}
          </Button>
        </div>
      )}
      {children}
    </div>
  );
}

function WorkspaceDialogs({ gameId, session, tests, showAddBase, showImportLaps, showHistory, onCloseAddBase, onCloseImportLaps, onCloseHistory }: {
  gameId: ExperimentGameId;
  session: Experiment;
  tests: ExperimentVersion[];
  showAddBase: boolean;
  showImportLaps: boolean;
  showHistory: boolean;
  onCloseAddBase: () => void;
  onCloseImportLaps: () => void;
  onCloseHistory: () => void;
}) {
  return (
    <>
      {showAddBase && <AddBaseDialog gameId={gameId} session={session} onClose={onCloseAddBase} />}
      {showImportLaps && <ImportLapsModal gameId={gameId} sessionId={session.id} tests={tests} onClose={onCloseImportLaps} />}
      {showHistory && <HistoryPanel sessionId={session.id} onClose={onCloseHistory} />}
    </>
  );
}

function AddBaseDialog({ gameId, session, onClose }: { gameId: ExperimentGameId; session: Experiment; onClose: () => void }) {
  if (gameId === "f1-2025") return null;
  if (gameId === "lmu") return <LmuAddBaseModal sessionId={session.id} onClose={onClose} />;
  return <AddBaseModal gameId={gameId} sessionId={session.id} lockedCar={session.carName ?? undefined} onClose={onClose} />;
}

function liveLapsText(lapsDone: number, lapTarget: number): string {
  if (lapsDone === 0) return m.tunes_no_live_laps({ count: lapTarget });
  if (lapsDone < lapTarget) return m.tunes_laps_this_run_progress({ done: lapsDone, target: lapTarget });
  return m.tunes_laps_this_run({ count: lapsDone });
}

/** Current stint strip — here rather than in the page header, since it's
 *  specifically about the live test run. */
function LiveStintStrip({ lapsDone, lapTarget: sessionLapTarget, lapTimes, pit, onReview, onClose }: {
  lapsDone: number;
  lapTarget: Experiment["lapTarget"];
  lapTimes: ExperimentStats["liveTimes"];
  pit: TelemetryState["pit"];
  onReview: () => void;
  onClose: () => void;
}) {
  // Phase 5 — track-length-aware stint nudge, advisory only. Falls back to 3
  // (the old hardcoded target) until the session payload carries one.
  const lapTarget = sessionLapTarget ?? 3;
  // Both ACC and AC-Evo populate acc.fuelPerLap; live-only (per-lap fuel for
  // recorded laps is Phase C).
  const fuelPerLap = pit?.fuelPerLap ?? null;
  return (
    <div className="shrink-0 flex items-center justify-between gap-3 flex-wrap px-3 py-2 border-b border-app-border">
      <div className="flex items-baseline gap-2">
        <span className="text-app-caption uppercase tracking-wider text-app-text-muted">{m.tunes_current_stint()}</span>
        <span className={`text-xs ${lapsDone < lapTarget ? "text-status-warning" : "text-app-text-dim"}`}>{liveLapsText(lapsDone, lapTarget)}</span>
      </div>
      <div className="flex items-center gap-4">
        <InlineStat label={m.tunes_best()} value={orDash(lapTimes.best, formatLapTime)} />
        <InlineStat label={m.tunes_average()} value={orDash(lapTimes.average, formatLapTime)} />
        <InlineStat label={m.tunes_fuel_per_lap()} value={orDash(fuelPerLap, formatFuel)} />
      </div>
      <div className="flex items-center gap-2">
        <Button variant="app-primary" size="app-sm" onClick={onReview}>
          {m.tunes_review_laps()}
        </Button>
        <Button variant="app-outline" size="app-sm" onClick={onClose}>
          {m.common_close()}
        </Button>
      </div>
    </div>
  );
}

function formatDuration(sec: number): string {
  if (sec < 60) return `${Math.round(sec)}s`;
  const totalMin = Math.round(sec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  return `${h}h ${min}m`;
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-app-surface-alt/30 rounded-lg p-3">
      <div className="text-app-caption text-app-text-muted uppercase tracking-wider mb-1">{label}</div>
      <div className="text-xl font-mono font-black tabular-nums leading-none text-app-text/90">{value}</div>
    </div>
  );
}

function InlineStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <span className="text-app-caption text-app-text-muted uppercase tracking-wider">{label}</span>
      <span className="text-sm font-mono tabular-nums text-app-text/90">{value}</span>
    </div>
  );
}

/** Per-lap breakdown for an expanded tune test. Fuel/lap is the real
 *  server-derived number (or "—" for legacy/unavailable laps); tyre wear stays
 *  "—" (no ACC/AC-Evo channel); the spun flag is omitted (parity Phase 2). */
