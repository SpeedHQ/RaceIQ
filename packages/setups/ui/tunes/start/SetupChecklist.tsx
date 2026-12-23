import { setupFileFormat } from "@raceiq/shared/racing/setups/file-formats";
import { type ReactNode, useState } from "react";
import { useSetupsHost } from "../../host";
import type { Experiment } from "../../../contracts";
import type { SetupCandidate, StartCar, StartTrackOption } from "../../../contracts/start";
import { AddBaseModal } from "../AddBaseModal";
import { carFolder, findCar, setupFolderPath, wasRenamed } from "./matching";

function Step({ number, done, title, children }: { number: number; done: boolean; title: string; children: ReactNode }) {
  return (
    <li className="flex min-w-0 gap-3">
      <span aria-hidden className={`flex size-6 shrink-0 items-center justify-center rounded-full border text-xs ${done ? "border-status-success text-status-success" : "border-app-border text-app-text-muted"}`}>
        {done ? "✓" : number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h4 className="text-xs font-semibold text-app-text">{title}</h4>
        {children}
      </div>
    </li>
  );
}

type Host = ReturnType<typeof useSetupsHost>;
type StartData = NonNullable<ReturnType<Host["useStartSetupFiles"]>["data"]>;
type GameId = "acc" | "ac-evo";

function findTrack(trackOptions: StartTrackOption[], experiment: Experiment): StartTrackOption | undefined {
  const sameFolder = trackOptions.filter((option) => option.folder === experiment.trackName);
  return trackOptions.find((option) => option.trackId === experiment.trackId) ?? (sameFolder.length === 1 ? sameFolder[0] : undefined);
}

function useCandidateActions({ experiment, gameId, car, track, onAdded }: { experiment: Experiment; gameId: GameId; car: StartCar | undefined; track: StartTrackOption | undefined; onAdded: (versionId: number) => void }) {
  const { m, useAddBase, useCopySetup } = useSetupsHost();
  const addBase = useAddBase();
  const copy = useCopySetup();
  const [error, setError] = useState<string | null>(null);
  const [savedAs, setSavedAs] = useState<string | null>(null);

  const act = async (candidate: SetupCandidate) => {
    setError(null);
    setSavedAs(null);
    try {
      if (candidate.match !== "other-track") {
        const version = await addBase.mutateAsync({ sessionId: experiment.id, setupPath: candidate.path, label: "v1", setHead: true });
        onAdded(version.id);
        return;
      }
      if (!car || !track) return;
      const placed = await copy.mutateAsync({ gameId, carName: carFolder(gameId, car), trackName: track.folder, sourcePath: candidate.path });
      if (wasRenamed(placed)) setSavedAs(placed.fileName);
    } catch {
      setError(candidate.match === "other-track" ? m.experiment_copy_failed() : m.tunes_add_base_error());
    }
  };

  return { act, busy: addBase.isPending || copy.isPending, error, savedAs };
}

function SaveStepBody({ data, car, gameId, foundCount }: { data: StartData | undefined; car: StartCar | undefined; gameId: GameId; foundCount: number }) {
  const { m } = useSetupsHost();
  if (!data) return null;
  return (
    <>
      <p className="break-all font-mono text-app-compact text-app-text-dim">{car ? setupFolderPath(data.expectedDir, carFolder(gameId, car)) : setupFolderPath(data.expectedDir)}</p>
      {!data.baseDir && foundCount === 0 && <p className="break-all text-app-compact text-status-warning">{m.experiment_game_folder_missing({ path: setupFolderPath(data.expectedDir) })}</p>}
    </>
  );
}

function CandidateRow({ candidate, trackOptions, disabled, onAct }: { candidate: SetupCandidate; trackOptions: StartTrackOption[]; disabled: boolean; onAct: () => void }) {
  const { Button, m, getLocale } = useSetupsHost();
  const detail = () => {
    const saved = m.experiment_saved_at({ time: new Date(candidate.modifiedAt).toLocaleString(getLocale()) });
    if (candidate.match === "exact") return saved;
    const layouts = trackOptions.filter((option) => option.folder === candidate.trackFolder).map((option) => option.name).join(", ");
    const where =
      candidate.match === "other-track"
        ? m.experiment_other_track({ folder: candidate.trackFolder })
        : m.experiment_shared_folder_label({ folder: candidate.trackFolder, layouts });
    return `${saved} · ${where}`;
  };

  return (
    <li className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-status-success/40 p-3">
      <div className="min-w-0">
        <p className="break-all font-mono text-xs text-app-text">{candidate.fileName}</p>
        <p className="text-app-compact text-app-text-dim">{detail()}</p>
      </div>
      <Button type="button" variant="app-primary" size="app-sm" disabled={disabled} onClick={onAct}>
        {candidate.match === "other-track" ? m.experiment_copy_to_track() : m.experiment_use_as_base()}
      </Button>
    </li>
  );
}

interface FoundSetupsProps {
  experiment: Experiment;
  gameId: GameId;
  car: StartCar | undefined;
  track: StartTrackOption | undefined;
  failed: boolean;
  found: SetupCandidate[];
  hasData: boolean;
  trackOptions: StartTrackOption[];
  onAdded: (versionId: number) => void;
}

function FoundSetups({ experiment, gameId, car, track, failed, found, hasData, trackOptions, onAdded }: FoundSetupsProps) {
  const { m } = useSetupsHost();
  const { act, busy, error, savedAs } = useCandidateActions({ experiment, gameId, car, track, onAdded });
  return (
    <>
          {failed && (
            <p role="alert" className="text-app-compact text-status-warning">
              {m.experiment_candidates_error()}
            </p>
          )}
          <ul aria-live="polite" className="flex min-w-0 flex-col gap-2">
            {found.map((candidate) => (
              <CandidateRow key={candidate.path} candidate={candidate} trackOptions={trackOptions} disabled={busy || (candidate.match === "other-track" && (!car || !track))} onAct={() => void act(candidate)} />
            ))}
          </ul>
          {found.some((candidate) => candidate.match === "other-track") && !track && hasData && <p className="text-app-compact text-status-warning">{m.experiment_layout_needed()}</p>}
          {savedAs && (
            <p role="status" className="break-all text-app-compact text-status-warning">
              {m.experiment_copied_as({ file: savedAs })}
            </p>
          )}
          {error && (
            <p role="alert" className="text-app-compact text-status-danger">
              {error}
            </p>
          )}
    </>
  );
}

export function SetupChecklist({
  experiment,
  onAdded,
  onDriveWithoutBase,
}: {
  experiment: Experiment;
  onAdded: (versionId: number) => void;
  onDriveWithoutBase: () => void;
}) {
  const { Button, m, useExperimentRun, useSetupCandidates, useStartSetupFiles } = useSetupsHost();
  const gameId = experiment.gameId === "acc" ? "acc" : "ac-evo";
  const { data } = useStartSetupFiles(gameId);
  const candidates = useSetupCandidates(experiment.id);
  const { data: run } = useExperimentRun();
  const runOpen = run?.experimentId === experiment.id && run.state !== "ended";
  const [adding, setAdding] = useState<"library" | "file" | null>(null);

  const trackOptions = data?.trackOptions ?? [];
  const car = findCar(data?.cars ?? [], experiment.carId ?? experiment.carName);
  const track = findTrack(trackOptions, experiment);
  const found = candidates.data ?? [];
  const { gameLabel } = setupFileFormat(gameId);

  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-lg border border-app-border bg-app-surface p-4">
      <div>
        <h3 className="text-sm font-semibold text-app-text">{m.experiment_checklist_title()}</h3>
        <p className="text-app-compact text-app-text-dim">{m.experiment_checklist_note()}</p>
      </div>
      <ol className="flex min-w-0 flex-col gap-4">
        <Step number={1} done={found.length > 0} title={m.experiment_checklist_save({ game: gameLabel })}>
          <SaveStepBody data={data} car={car} gameId={gameId} foundCount={found.length} />
        </Step>
        <Step number={2} done={found.length > 0} title={found.length > 0 ? m.experiment_checklist_found() : m.experiment_checklist_waiting()}>
          <FoundSetups experiment={experiment} gameId={gameId} car={car} track={track} failed={candidates.isError} found={found} hasData={Boolean(data)} trackOptions={trackOptions} onAdded={onAdded} />
        </Step>
        <Step number={3} done={false} title={m.experiment_checklist_start()}>
          <p className="text-app-compact text-app-text-dim">{m.experiment_checklist_start_note()}</p>
        </Step>
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="app-outline" size="app-sm" onClick={() => setAdding("library")}>
          {m.experiment_base_library()}
        </Button>
        <Button type="button" variant="app-outline" size="app-sm" onClick={() => setAdding("file")}>
          {m.experiment_browse_files()}
        </Button>
        {!runOpen && (
          <Button type="button" variant="app-outline" size="app-sm" onClick={onDriveWithoutBase}>
            {m.experiment_drive_without_base()}
          </Button>
        )}
      </div>
      {adding && (
        <AddBaseModal
          gameId={gameId}
          sessionId={experiment.id}
          lockedCar={experiment.carId ?? experiment.carName ?? undefined}
          initialSource={adding}
          onAdded={onAdded}
          onClose={() => setAdding(null)}
        />
      )}
    </section>
  );
}
