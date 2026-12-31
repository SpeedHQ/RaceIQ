import { type ComponentType, type ReactNode, useEffect, useRef, useState } from "react";
import { AddBaseModal } from "./AddBaseModal";
import { LmuAddBaseModal } from "./LmuAddBaseModal";
import { TrashDialog } from "./experiment/TrashDialog";
import { VersionDetail } from "./experiment/VersionDetail";
import { VersionList } from "./experiment/VersionList";
import { FocusSwitcher } from "./FocusSwitcher";
import { HistoryPanel } from "./HistoryPanel";
import { ImportLapsModal } from "./ImportLapsModal";
import { PAGE_CLASS, PageHeader } from "./PageHeader";
import type { TrackPanelProps } from "./track-panel";
import { TuneSetupChat } from "./TuneSetupChat";
import { ExperimentGuideModal } from "./ExperimentGuideModal";
import { ChangedSetups } from "./run/ChangedSetups";
import { splitLatestRun, StartBar } from "./run/StartBar";
import { TestScreen } from "./run/TestScreen";
import { SetupChecklist } from "./start/SetupChecklist";
import { useExperimentLaps } from "./useExperimentLaps";
import { useExperimentNavigation } from "./useExperimentNavigation";
import type { Experiment, ExperimentGameId, ExperimentVersion } from "../../contracts";
import { useAccCarName, useResolveNames } from "@raceiq/client-platform/hooks/catalog-queries";
import { m } from "@raceiq/client-platform/messages";
import { useAddBase, useCaptureSetup, useExperiment, useExperimentRun, useExperimentVersions, useStartExperimentRun } from "../queries/experiments";
import { CARD, CARD_PILL, PAGE_PILL, PRIMARY_PILL, QUIET } from "../tune/browser/styles";

const NO_VERSIONS: ExperimentVersion[] = [];

type DialogName = "guide" | "add-base" | "changed-setup" | "import-laps" | "history" | "trash";

/**
 * One experiment at its own address (/<game>/experiments/<id>): its versions with the engineer's chat, and the live
 * test screen on top of them. The page opens on the test screen while a test of this experiment is open.
 */
export function ExperimentWorkspace({ TrackPanel, gameId, experimentId }: { TrackPanel: ComponentType<TrackPanelProps>; gameId: ExperimentGameId; experimentId: number }) {
  const { openList, openExperiment, openReview } = useExperimentNavigation();
  const { data: session, isLoading: loadingSession, isError: sessionError } = useExperiment(experimentId);
  const { data: tests = NO_VERSIONS, isError: versionsError, isLoading: loadingVersions } = useExperimentVersions(experimentId);
  const { data: latestRun } = useExperimentRun();
  const addBase = useAddBase();
  const captureSetup = useCaptureSetup();
  const startRun = useStartExperimentRun();
  const chatRef = useRef<HTMLDivElement>(null);
  const laps = useExperimentLaps(experimentId, tests);
  const { carLabel, trackLabel } = useSessionLabels(gameId, session);
  const [dialog, setDialog] = useState<DialogName | null>(null);
  const headVersionId = session?.headVersionId ?? null;
  const { head, selected, select } = useSelectedVersion(tests, headVersionId);

  useMissingBaseRepair(session, tests, loadingVersions, addBase);

  const { run } = splitLatestRun(latestRun, experimentId);
  const [screen, setScreen] = useWorkspaceScreen(latestRun, run);

  if (loadingSession || sessionError || !session) return <WorkspaceNotice loading={loadingSession} failed={sessionError} onBack={() => openList(gameId)} />;

  const subtitle = [carLabel, trackLabel].filter(Boolean).join(", ");
  const { hasBase, needsBase, showChecklist } = setupBaseState(gameId, session, tests, loadingVersions);

  const start = { ...startRun, mutate: (input: Parameters<typeof startRun.mutate>[0]) => startRun.mutate(input, { onSuccess: () => setScreen("test") }) };
  const changedSetup = () => {
    if (gameId === "f1-2025") captureSetup.mutate(session.id);
    else setDialog("changed-setup");
  };
  const tryNextChange = () => {
    setScreen("versions");
    requestAnimationFrame(() => chatRef.current?.querySelector<HTMLElement>("textarea, input")?.focus());
  };
  const chat = <TuneSetupChat keyTerms={[trackLabel, carLabel]} sessionId={session.id} headVersionId={headVersionId} />;
  const notices = <WorkspaceNotices gameId={gameId} session={session} tests={tests} captureSetup={captureSetup} />;
  const dialogs = <WorkspaceDialogs open={dialog} gameId={gameId} session={session} tests={tests} testedVersionId={run?.version?.id} onClose={() => setDialog(null)} />;

  if (screen === "test" && (run || !hasTests(gameId))) {
    return (
      <>
        <TestScreen
          TrackPanel={TrackPanel}
          gameId={gameId}
          experiment={session}
          run={run}
          versions={tests}
          subtitle={subtitle}
          laps={laps}
          chat={chat}
          notices={notices}
          onBack={() => setScreen("versions")}
          onReview={(search) => openReview(gameId, session.id, search)}
          onChangedSetup={changedSetup}
          onNextChange={tryNextChange}
        />
        {dialogs}
      </>
    );
  }

  return (
    <div className={PAGE_CLASS}>
      <PageHeader title={session.name} subtitle={subtitle} back={{ label: m.review_back_to_experiments(), onClick: () => openList(gameId) }}>
        {!hasTests(gameId) && <button type="button" className={PAGE_PILL} onClick={() => setScreen("test")}>{m.nav_dashboard()}</button>}
        <FocusSwitcher experimentId={session.id} focus={session.focus} />
        <button type="button" className={PAGE_PILL} onClick={() => setDialog("guide")}>{m.experiment_guide()}</button>
      </PageHeader>
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-3.5 @min-[1000px]/workspace:grid-cols-[minmax(0,1fr)_minmax(290px,25cqw)] @min-[1000px]/workspace:grid-rows-[minmax(0,1fr)]">
        <div className="flex min-h-0 min-w-0 flex-col gap-3.5">
          {notices}
          {!loadingVersions && hasTests(gameId) && (
            <StartBar key={session.id} experiment={session} head={head} bestLapS={laps.bestLapS} awaitingBase={showChecklist} hasBase={hasBase} start={start} onOpenTest={() => setScreen("test")} onOpenExperiment={openExperiment} />
          )}
          <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-3.5 @min-[1000px]/workspace:grid-cols-[minmax(250px,2fr)_minmax(0,5fr)] @min-[1000px]/workspace:grid-rows-[minmax(0,1fr)]">
            <VersionsPanel gameId={gameId} session={session} tests={tests} failed={versionsError} head={head} selectedId={selected?.id ?? null} laps={laps} captureSetup={captureSetup} onSelect={select} onOpenDialog={setDialog} />
            {showChecklist ? (
              <SetupChecklist experiment={session} onAdded={() => {}} onDriveWithoutBase={() => start.mutate({ experimentId: session.id })} />
            ) : selected ? (
              <VersionDetail gameId={gameId} version={selected} tests={tests} headVersionId={headVersionId} laps={laps} onSelect={select} onReview={(versionId) => openReview(gameId, session.id, { versionId })} />
            ) : (
              <section className={`${CARD} px-5.5 py-5 ${QUIET}`}>{loadingVersions ? m.common_loading() : m.experiment_no_versions_yet()}</section>
            )}
          </div>
        </div>
        <EngineerPanel focus={session.focus} needsBase={needsBase} onAddBase={() => setDialog("add-base")}>
          <div ref={chatRef} className="flex min-h-[28rem] flex-1 flex-col overflow-hidden @min-[1000px]/workspace:min-h-0">{chat}</div>
        </EngineerPanel>
      </div>
      {dialogs}
    </div>
  );
}

const hasTests = (gameId: ExperimentGameId) => gameId !== "lmu";

type WorkspaceScreen = "versions" | "test";

/** Null until the latest test is known; it decides which screen opens first. */
function useWorkspaceScreen(latestRun: ReturnType<typeof useExperimentRun>["data"], run: ReturnType<typeof splitLatestRun>["run"]) {
  const state = useState<WorkspaceScreen | null>(null);
  const [screen, setScreen] = state;
  if (screen === null && latestRun !== undefined) setScreen(run && run.state !== "ended" ? "test" : "versions");
  return state;
}

function useSelectedVersion(tests: ExperimentVersion[], headVersionId: number | null) {
  const [selection, setSelection] = useState<{ versionId: number; headVersionId: number | null } | null>(null);
  const head = tests.find((test) => test.id === headVersionId) ?? null;
  // A new active version is what the driver works on next, so it takes over from the picked one.
  const picked = selection?.headVersionId === headVersionId ? tests.find((test) => test.id === selection.versionId) : undefined;
  return { head, selected: picked ?? head ?? tests.at(-1) ?? null, select: (versionId: number) => setSelection({ versionId, headVersionId }) };
}

type CaptureSetup = ReturnType<typeof useCaptureSetup>;

function WorkspaceNotices({ gameId, session, tests, captureSetup }: { gameId: ExperimentGameId; session: Experiment; tests: ExperimentVersion[]; captureSetup: CaptureSetup }) {
  return (
    <>
      {gameId !== "f1-2025" && <ChangedSetups experimentId={session.id} versions={tests} />}
      {captureSetup.isError && <p role="alert" className="text-app-detail text-status-danger">{captureSetup.error.message || m.tunes_capture_setup_error()}</p>}
    </>
  );
}

function VersionsPanel({ gameId, session, tests, failed, head, selectedId, laps, captureSetup, onSelect, onOpenDialog }: {
  gameId: ExperimentGameId;
  session: Experiment;
  tests: ExperimentVersion[];
  failed: boolean;
  head: ExperimentVersion | null;
  selectedId: number | null;
  laps: ReturnType<typeof useExperimentLaps>;
  captureSetup: CaptureSetup;
  onSelect: (versionId: number) => void;
  onOpenDialog: (dialog: DialogName) => void;
}) {
  return (
    <section aria-label={m.experiment_versions()} className={`${CARD} flex min-h-0 flex-col px-4.5 pt-4.5 pb-4.5 @min-[1000px]/workspace:overflow-y-auto @min-[1000px]/workspace:[scrollbar-width:thin]`}>
      <h2 className="mb-3 text-app-heading font-medium text-app-text">{m.experiment_versions()}</h2>
      {failed && <p role="alert" className="text-app-detail text-status-danger">{m.tunes_load_version_history_error()}</p>}
      <VersionList tests={tests} headVersionId={session.headVersionId ?? null} selectedId={selectedId} laps={laps} onSelect={onSelect} />
      {head && <p className={`mt-3 ${QUIET}`}>{m.experiment_next_branch({ number: head.version, version: head.label })}</p>}
      <div className="mt-3.5 flex flex-wrap gap-2">
        {gameId === "f1-2025" ? (
          <button type="button" className={CARD_PILL} disabled={captureSetup.isPending} onClick={() => captureSetup.mutate(session.id)}>{captureSetup.isPending ? m.tunes_capturing_setup() : m.tunes_capture_setup()}</button>
        ) : (
          <button type="button" className={CARD_PILL} onClick={() => onOpenDialog("add-base")}>{m.tunes_add_base_title()}</button>
        )}
        <button type="button" className={CARD_PILL} onClick={() => onOpenDialog("import-laps")}>{m.tunes_add_laps_from_history()}</button>
        <button type="button" className={CARD_PILL} onClick={() => onOpenDialog("history")}>{m.tunes_history()}</button>
        <button type="button" className={CARD_PILL} onClick={() => onOpenDialog("trash")}>{m.experiment_trash()}</button>
      </div>
    </section>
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
function useSessionLabels(gameId: ExperimentGameId, session: Experiment | undefined) {
  const accCarName = useAccCarName();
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

function noticeText(loading: boolean, failed: boolean): string {
  if (loading) return m.tunes_loading_experiment();
  return failed ? m.tunes_load_experiment_error() : m.tunes_experiment_not_found();
}

function WorkspaceNotice({ loading, failed, onBack }: { loading: boolean; failed: boolean; onBack: () => void }) {
  return (
    <div className={PAGE_CLASS}>
      <PageHeader title={m.experiment_list_title()} back={{ label: m.review_back_to_experiments(), onClick: onBack }} />
      <p role={failed ? "alert" : undefined} className={failed ? "text-status-danger" : "text-app-text-muted"}>{noticeText(loading, failed)}</p>
    </div>
  );
}

function EngineerPanel({ focus, needsBase, onAddBase, children }: { focus: Experiment["focus"]; needsBase: boolean; onAddBase: () => void; children: ReactNode }) {
  const label = focus === "driver" ? m.experiment_focus_driver_agent_label() : m.experiment_focus_car_agent_label();
  return (
    <section aria-label={label} className="flex min-h-0 min-w-0 flex-col gap-2.5">
      <h2 className="px-1 text-app-heading font-medium text-app-text">{label}</h2>
      {needsBase && (
        <div className={`${CARD} grid shrink-0 justify-items-start gap-2.5 px-4.5 py-4`}>
          <p className={QUIET}>{m.experiment_engineer_no_base()}</p>
          <button type="button" className={PRIMARY_PILL} onClick={onAddBase}>{m.experiment_engineer_add_setup()}</button>
        </div>
      )}
      {children}
    </section>
  );
}

function WorkspaceDialogs({ open, gameId, session, tests, testedVersionId, onClose }: { open: DialogName | null; gameId: ExperimentGameId; session: Experiment; tests: ExperimentVersion[]; testedVersionId: number | undefined; onClose: () => void }) {
  switch (open) {
    case "guide": return <ExperimentGuideModal onClose={onClose} />;
    case "add-base": return <AddBaseDialog gameId={gameId} session={session} onClose={onClose} />;
    case "changed-setup": return <AddBaseDialog gameId={gameId} session={session} parentVersionId={testedVersionId} onClose={onClose} />;
    case "import-laps": return <ImportLapsModal gameId={gameId} sessionId={session.id} tests={tests} onClose={onClose} />;
    case "history": return <HistoryPanel sessionId={session.id} onClose={onClose} />;
    case "trash": return <TrashDialog experimentId={session.id} onClose={onClose} />;
    default: return null;
  }
}

function AddBaseDialog({ gameId, session, parentVersionId, onClose }: { gameId: ExperimentGameId; session: Experiment; parentVersionId?: number; onClose: () => void }) {
  if (gameId === "f1-2025") return null;
  if (gameId === "lmu") return <LmuAddBaseModal sessionId={session.id} onClose={onClose} />;
  return <AddBaseModal gameId={gameId} sessionId={session.id} lockedCar={session.carName ?? undefined} parentVersionId={parentVersionId} onClose={onClose} />;
}
