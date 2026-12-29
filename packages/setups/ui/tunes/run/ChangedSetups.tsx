import { useState } from "react";
import type { ExperimentVersion, SetupCandidate } from "../../../contracts";
import { m } from "@raceiq/client-platform/messages";
import { useRestoreSetup, useSaveSetupVersion } from "../../queries/experiments";
import { useSetupCandidates } from "../../queries/setup-files";
import { CARD_PILL, PRIMARY_PILL } from "../../tune/browser/styles";

export function ChangedSetups({ experimentId, versions }: { experimentId: number; versions: ExperimentVersion[] }) {
  const { data } = useSetupCandidates(experimentId);
  // Restoring moves the version to another file, so the server stops listing this one as changed.
  const [restored, setRestored] = useState<SetupCandidate[]>([]);
  const modified = data?.filter((candidate) => candidate.change === "modified") ?? [];
  const kept = restored.filter((candidate) => !modified.some((item) => item.path === candidate.path));
  const forget = (path: string) => setRestored((current) => current.filter((candidate) => candidate.path !== path));
  return [...modified, ...kept].map((candidate) => {
    const version = versions.find((item) => item.id === candidate.versionId);
    return version && (
      <ChangedSetup
        key={candidate.path}
        candidate={candidate}
        version={version}
        onRestore={() => setRestored((current) => [...current.filter((item) => item.path !== candidate.path), candidate])}
        onDone={() => forget(candidate.path)}
      />
    );
  });
}

function restoreHasNoCopy(version: ExperimentVersion, error: Error | null): boolean {
  return version.setupSha256 === null || (error as (Error & { code?: string }) | null)?.code === "no-stored-copy";
}

function ChangeStatus({ pending, noCopy, restoredPath, failed }: { pending: boolean; noCopy: boolean; restoredPath: string | undefined; failed: boolean }) {
  return (
    <>
      {pending && <p className="w-full text-app-text-muted">{m.experiment_run_wait()}</p>}
      {noCopy && <p className="w-full text-status-warning">{m.experiment_setup_no_copy()}</p>}
      {restoredPath !== undefined && <p role="status" className="w-full break-all text-app-text-muted">{m.experiment_setup_restored({ path: restoredPath })}</p>}
      {failed && (
        <p role="alert" className="w-full text-status-danger">
          {m.experiment_run_action_error()}
        </p>
      )}
    </>
  );
}

function ChangedSetup({ candidate, version, onRestore, onDone }: { candidate: SetupCandidate; version: ExperimentVersion; onRestore: () => void; onDone: () => void }) {
  const save = useSaveSetupVersion();
  const restore = useRestoreSetup();
  const noCopy = restoreHasNoCopy(version, restore.error);
  const pending = save.isPending || restore.isPending;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-app-card bg-app-card px-5.5 py-3.5 text-app-detail">
      <p className="min-w-0 flex-1 break-words text-app-text">{m.experiment_setup_changed({ file: candidate.fileName, version: version.label })}</p>
      <button type="button" className={PRIMARY_PILL} disabled={pending} onClick={() => save.mutate({ experimentId: version.experimentId, setupPath: candidate.path, parentVersionId: version.id }, { onSuccess: onDone })}>
        {m.experiment_setup_save_new()}
      </button>
      {!noCopy && !restore.isSuccess && (
        <button type="button" className={CARD_PILL} disabled={pending} onClick={() => {
          onRestore();
          restore.mutate({ experimentId: version.experimentId, versionId: version.id }, { onError: onDone });
        }}>
          {m.experiment_setup_restore()}
        </button>
      )}
      <ChangeStatus pending={pending} noCopy={noCopy} restoredPath={restore.data?.path} failed={Boolean(save.error || (restore.error && !noCopy))} />
    </div>
  );
}
