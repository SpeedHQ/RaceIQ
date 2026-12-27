import { isPaceLap } from "@raceiq/shared/racing/lap-classification"
import { getGame } from "@raceiq/shared/games/registry"
import { isPitCycleLap } from "@raceiq/analysis-core/racing/laps/pit-cycle"
import { useNavigate } from "@tanstack/react-router";
import { type ComponentType, useEffect, useMemo, useRef, useState } from "react";
import { groupExperimentLaps, mergeExperimentLaps } from "./experiment-laps";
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
import type { ExperimentGameId, ExperimentLapMetric, ExperimentVersion } from "../../contracts";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useAccCarName, useResolveNames } from "@raceiq/client-platform/hooks/catalog-queries";
import { useLaps } from "@raceiq/client-platform/hooks/laps";
import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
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
  const baseSeededForSession = useRef<number | null>(null);
  /** Setup file the session is currently on: the head test's version, falling
   *  back to the session's base setup (before any test exists). */
  const { data: lapMetrics = [] } = useExperimentLapMetrics(experimentId);
  const accCarName = useAccCarName();
  const { data: allLaps = [] } = useLaps();
  const liveSessionLaps = useTelemetryStore((s) => s.sessionLaps);
  const livePit = useTelemetryStore((s) => s.pit);

  // A setup-backed session must always expose its selected file as v1. Older
  // sessions and interrupted creates can leave the session row ahead of its
  // version row; repair that invariant before rendering an empty graph.
  useEffect(() => {
    if (loadingVersions || !session?.baseSetupPath || tests.length > 0 || baseSeededForSession.current === session.id) return;
    baseSeededForSession.current = session.id;
    addBase.mutate({
      sessionId: session.id,
      setupPath: session.baseSetupPath,
      label: "v1",
      setHead: true,
    });
  }, [addBase, loadingVersions, session, tests.length]);

  // Header car/track labels: setup-file-seeded sessions carry names directly;
  // IDs resolve names for older rows without labels.
  const { data: names } = useResolveNames(session?.trackId != null ? [session.trackId] : [], session?.carId != null ? [session.carId] : []);

  // Persisted membership is authoritative when live metadata overlaps it.
  const sessionLapPool = useMemo(() => mergeExperimentLaps(allLaps, liveSessionLaps, experimentId), [allLaps, liveSessionLaps, experimentId]);

  // Server-derived per-lap metrics (fuel/lap + worst-tyre wear),
  // keyed by lap id for the table + the session Fuel/lap card.
  const metricsById = useMemo(() => {
    const m = new Map<number, ExperimentLapMetric>();
    for (const entry of lapMetrics) m.set(entry.lapId, entry);
    return m;
  }, [lapMetrics]);

  // Test membership follows the server stamp, not creation time or current HEAD.
  // Outlaps/inlaps/pit laps carry no tuning signal — excluded outright from
  // grouping, counts, and aggregates below.
  const experimentLapPool = useMemo(() => sessionLapPool.filter((l) => isPaceLap(l.classification) && !isPitCycleLap(l)), [sessionLapPool]);

  const lapsByTest = useMemo(() => groupExperimentLaps(experimentLapPool, tests), [experimentLapPool, tests]);

  // Session-wide stat rollups (hide a card when its value is unavailable).
  const validLaps = useMemo(() => experimentLapPool.filter((l) => l.isValid && l.lapTime > 0), [experimentLapPool]);
  const lapCount = experimentLapPool.length;
  const bestLap = validLaps.length ? Math.min(...validLaps.map((l) => l.lapTime)) : null;
  const avgLap = validLaps.length ? validLaps.reduce((s, l) => s + l.lapTime, 0) / validLaps.length : null;
  const driveTime = experimentLapPool.reduce((s, l) => s + (l.lapTime > 0 ? l.lapTime : 0), 0);
  // Session Fuel/lap: average over the session's laps that have a real fuel
  // metric. null (card hidden) when none do — never a fabricated 0.
  const fuelVals = useMemo(() => experimentLapPool.map((l) => metricsById.get(l.id)?.fuelPerLap).filter((v): v is number => v != null), [experimentLapPool, metricsById]);
  const avgFuel = fuelVals.length ? fuelVals.reduce((s, v) => s + v, 0) / fuelVals.length : null;
  // Best setup = the tune test with the fastest single valid lap.
  const bestTest = useMemo(() => {
    let best: { test: ExperimentVersion; lapTime: number } | null = null;
    for (const t of tests) {
      const laps = (lapsByTest.get(t.id) ?? []).filter((l) => l.isValid && l.lapTime > 0);
      if (!laps.length) continue;
      const lapTime = Math.min(...laps.map((l) => l.lapTime));
      if (!best || lapTime < best.lapTime) best = { test: t, lapTime };
    }
    return best;
  }, [tests, lapsByTest]);

  // Live stint summary (right panel) straight from the telemetry store.
  const liveValid = useMemo(() => liveSessionLaps.filter((l) => l.isValid && isPaceLap(l.classification) && l.lapTime > 0), [liveSessionLaps]);
  const liveBest = liveValid.length ? Math.min(...liveValid.map((l) => l.lapTime)) : null;
  const liveAvg = liveValid.length ? liveValid.reduce((s, l) => s + l.lapTime, 0) / liveValid.length : null;
  // Both ACC and AC-Evo populate acc.fuelPerLap; live-only (per-lap fuel for
  // recorded laps is Phase C).
  const liveFuelPerLap = livePit?.fuelPerLap ?? null;
  const lapsDone = liveSessionLaps.length;
  // Phase 5 — track-length-aware stint nudge, advisory only. Falls back to 3
  // (the old hardcoded target) until the session payload lands.
  const lapTarget = session?.lapTarget ?? 3;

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

  if (loadingSession || sessionError || !session) {
    return (
      <div className="flex-1 p-3">
        <BackButton onClick={clearSession} className="mb-3" />
        <div role={sessionError ? "alert" : undefined} className={`text-sm mt-3 ${sessionError ? "text-status-danger" : "text-app-text-dim"}`}>
          {loadingSession ? m.tunes_loading_experiment() : sessionError ? m.tunes_load_experiment_error() : m.tunes_experiment_not_found()}
        </div>
      </div>
    );
  }

  const rawCarLabel = session.carName ?? (session.carId != null ? names?.carNames[session.carId] : undefined) ?? null;
  const carLabel = gameId === "acc" ? accCarName(rawCarLabel) : rawCarLabel;
  const rawTrackLabel = session.trackName ?? (session.trackId != null ? names?.trackNames[session.trackId] : undefined) ?? null;
  // Session trackName can be a raw folder slug (e.g. "brands_hatch") — turn
  // slug-looking values into a friendly title-cased label.
  const trackLabel = rawTrackLabel && /^[a-z0-9_-]+$/.test(rawTrackLabel) ? rawTrackLabel.replace(/[_-]+/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase()) : rawTrackLabel;
  const subtitle = [carLabel, trackLabel].filter(Boolean).join(" · ");
  const hasBase = session.baseSetupPath != null || tests.some((t) => t.kind === "setup" && t.setupPath != null);
  const needsBase = gameId !== "f1-2025" && !loadingVersions && !hasBase;
  const showChecklist = needsBase && gameId !== "lmu" && session.focus === "car";

  return (
    <div className="h-full flex flex-col overflow-y-auto @5xl/workspace:overflow-hidden p-3 gap-3">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-app-title font-semibold text-app-text">
          <span className="text-app-text-muted font-mono mr-2">#{session.seq}</span>
          {session.name}
        </h1>
        <div className="flex items-center gap-2">
          <Button variant="app-outline" size="app-sm" onClick={() => setGuideOpen(true)}>
            Guide
          </Button>
          <FocusSwitcher experimentId={session.id} focus={session.focus} />
        </div>
      </div>
      {subtitle && <div className="mt-0.5 text-app-subtext text-app-text-muted">{subtitle}</div>}
      {guideOpen && <ExperimentGuideModal onClose={() => setGuideOpen(false)} />}

      {!loadingVersions && (
        <RunPanel
          key={session.id}
          experiment={session}
          head={tests.find((t) => t.id === session.headVersionId) ?? null}
          estimatedLapSec={bestLap}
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
                {showChecklist && (
                  <SetupChecklist
                    experiment={session}
                    onAdded={() => setTestPhase("idle")}
                    onDriveWithoutBase={() => startRun.mutate({ experimentId: session.id })}
                  />
                )}
                {!showChecklist && (
                  <>
                {/* Session overview — always rendered as placeholders ("—") so
                    the row layout doesn't jump once laps start landing. */}
                <div className="grid grid-cols-2 @3xl/workspace:grid-cols-3 @5xl/workspace:grid-cols-6 gap-2 p-2 border-b border-app-border">
                  <StatCard label={m.tunes_laps_heading()} value={String(lapCount)} />
                  <StatCard label={m.tunes_best_lap()} value={bestLap != null ? formatLapTime(bestLap) : "—"} />
                  <StatCard label={m.tunes_best_setup()} value={bestTest ? `${bestTest.test.label} · ${formatLapTime(bestTest.lapTime)}` : "—"} />
                  <StatCard label={m.tunes_average_valid_lap()} value={avgLap != null ? formatLapTime(avgLap) : "—"} />
                  <StatCard label={m.tunes_drive_time()} value={driveTime > 0 ? formatDuration(driveTime) : "—"} />
                  <StatCard label={m.tunes_fuel_per_lap()} value={avgFuel != null ? `${avgFuel.toFixed(2)} L` : "—"} />
                  {/* Tyre deg card omitted — ACC/AC-Evo expose no genuine tyre-wear channel. */}
                  {versionsError && (
                    <div role="alert" className="mx-2 mt-2 rounded border border-status-danger/40 bg-status-danger/10 px-2 py-1 text-app-compact text-status-danger">
                      {m.tunes_load_version_history_error()}
                    </div>
                  )}
                </div>
                  </>
                )}
                <div className="flex items-center justify-between px-2 pt-2 flex-wrap gap-1">
                  <span className="text-app-caption uppercase tracking-wider text-app-text-muted">{m.tunes_version_tree()}</span>
                  <div className="flex items-center gap-2">
                    <Button variant="app-outline" size="app-sm" onClick={() => setShowImportLaps(true)}>
                      {m.tunes_add_laps_from_history()}
                    </Button>
                    {gameId !== "f1-2025" ? (
                      <Button variant="app-outline" size="app-sm" onClick={() => setShowAddBase(true)}>
                        {m.tunes_add_base_title()}
                      </Button>
                    ) : (
                      <Button variant="app-outline" size="app-sm" disabled={captureSetup.isPending} onClick={() => captureSetup.mutate(session.id)}>
                        {captureSetup.isPending ? m.tunes_capturing_setup() : m.tunes_capture_setup()}
                      </Button>
                    )}
                    <Button variant="app-outline" size="app-sm" onClick={() => setShowHistory(true)}>
                      {m.tunes_history()}
                    </Button>
                  </div>
                </div>
                <VersionGraph
                  sessionId={session.id}
                  gameId={gameId}
                  tests={tests}
                  headVersionId={session?.headVersionId ?? null}
                  lapsByTest={lapsByTest}
                  metricsById={metricsById}
                  onOpenReview={(t) => openReview(t.id)}
                />
                {captureSetup.isError && (
                  <div role="alert" className="mx-2 mt-2 rounded border border-status-danger/40 bg-status-danger/10 px-2 py-1 text-app-compact text-status-danger">
                    {captureSetup.error?.message || m.tunes_capture_setup_error()}
                  </div>
                )}
                {tests.length >= 2 && <ArmComparisonPanel sessionId={session.id} tests={tests} />}
                {showAddBase && gameId === "lmu" && <LmuAddBaseModal sessionId={session.id} onClose={() => setShowAddBase(false)} />}
                {showAddBase && gameId !== "f1-2025" && gameId !== "lmu" && <AddBaseModal gameId={gameId} sessionId={session.id} lockedCar={session.carName ?? undefined} onClose={() => setShowAddBase(false)} />}
                {showImportLaps && <ImportLapsModal gameId={gameId} sessionId={session.id} tests={tests} onClose={() => setShowImportLaps(false)} />}
                {showHistory && <HistoryPanel sessionId={session.id} onClose={() => setShowHistory(false)} />}
              </>
            ) : (
              <div className="h-full flex flex-col min-h-0">
                {/* Current stint strip — moved here from the page header (plan
                    follow-up) since it's specifically about the live test run. */}
                <div className="shrink-0 flex items-center justify-between gap-3 flex-wrap px-3 py-2 border-b border-app-border">
                  <div className="flex items-baseline gap-2">
                    <span className="text-app-caption uppercase tracking-wider text-app-text-muted">{m.tunes_current_stint()}</span>
                    <span className={`text-xs ${lapsDone < lapTarget ? "text-status-warning" : "text-app-text-dim"}`}>
                      {lapsDone === 0
                        ? m.tunes_no_live_laps({ count: lapTarget })
                        : lapsDone < lapTarget
                          ? m.tunes_laps_this_run_progress({ done: lapsDone, target: lapTarget })
                          : m.tunes_laps_this_run({ count: lapsDone })}
                    </span>
                  </div>
                  <div className="flex items-center gap-4">
                    <InlineStat label={m.tunes_best()} value={liveBest != null ? formatLapTime(liveBest) : "—"} />
                    <InlineStat label={m.tunes_average()} value={liveAvg != null ? formatLapTime(liveAvg) : "—"} />
                    <InlineStat label={m.tunes_fuel_per_lap()} value={liveFuelPerLap != null ? `${liveFuelPerLap.toFixed(2)} L` : "—"} />
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="app-primary"
                      size="app-sm"
                      onClick={() => {
                        const lapIds = liveSessionLaps.map((l) => l.id);
                        setTestPhase("idle");
                        navigate({
                          to: `/${routePrefix}/experiments/${experimentId}/review`,
                          search: { laps: lapIds.join(",") },
                          // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        } as any);
                      }}
                    >
                      {m.tunes_review_laps()}
                    </Button>
                    <Button variant="app-outline" size="app-sm" onClick={() => setTestPhase("idle")}>
                      {m.common_close()}
                    </Button>
                  </div>
                </div>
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
          <div className="min-h-0 flex flex-col border border-app-border rounded-lg overflow-hidden">
            <div className="shrink-0 border-b border-app-border px-2 py-1.5">
              <PanelSectionHeader title={session.focus === "driver" ? m.experiment_focus_driver_agent_label() : m.experiment_focus_car_agent_label()}>
                <Button variant="app-primary" size="app-sm" onClick={() => setTestPhase("live")}>
                  {m.nav_dashboard()}
                </Button>
              </PanelSectionHeader>
            </div>
            {needsBase && (
              <div className="shrink-0 space-y-2 border-b border-app-border p-2">
                <p className="text-app-compact text-app-text-dim">{m.experiment_engineer_no_base()}</p>
                <Button variant="app-outline" size="app-sm" onClick={() => setShowAddBase(true)}>
                  {m.experiment_engineer_add_setup()}
                </Button>
              </div>
            )}
            <div ref={chatRef} className="flex-1 min-h-0 flex flex-col overflow-hidden p-2">
              <TuneSetupChat keyTerms={[trackLabel, carLabel]} sessionId={session.id} headVersionId={session?.headVersionId ?? null} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Filename stem (no directory, no .json) of a setup path. */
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
