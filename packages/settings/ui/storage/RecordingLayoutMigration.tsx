import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { useIsMutating, useMutationState } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useLayoutEffect, useState } from "react";
import { ArrowRight, Folder, FolderInput, FolderTree, ShieldCheck } from "lucide-react";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import type { RecordingLayoutMigrationStatus } from "../../contracts";
import { useRecordingLayoutMigration, useSelectRecordingDirectory, useStartRecordingLayoutMigration } from "./recording-storage";
import { m } from "@raceiq/client-platform/messages";
import { previewRecordingDirectories } from "./recording-storage-paths";

type MigrationProgress = RecordingLayoutMigrationStatus["progress"];

const START_ERROR_MESSAGES: Record<string, () => string> = {
  INVALID_DIRECTORY: () => m.storage_directory_error_invalid_directory(),
  UNSUPPORTED_FILESYSTEM: () => m.recording_layout_migration_unsupported_filesystem(),
  DESTINATION_CONFLICT: () => m.storage_directory_error_destination_conflict(),
  MIGRATION_ACTIVE: () => m.recording_layout_migration_busy(),
  MOVE_ACTIVE: () => m.recording_layout_migration_busy(),
  IMPORT_ACTIVE: () => m.recording_layout_migration_busy(),
  RECORDING_ACTIVE: () => m.recording_layout_migration_busy(),
  LAYOUT_MIGRATION_PENDING: () => m.recording_layout_migration_pending(),
};

function startErrorText(error: Error): string {
  const code = "code" in error ? String(error.code) : "";
  return START_ERROR_MESSAGES[code]?.() ?? m.recording_layout_migration_retry_error();
}

/** A migration that already has a destination keeps it until it completes; otherwise the driver chooses. */
function migrationTarget(data: RecordingLayoutMigrationStatus | undefined, completed: boolean, chooseNew: boolean, destination: string) {
  const pending = data?.destinationDirectory;
  if (pending && !completed) return { locked: true, newLocation: pending !== data.directory, target: pending };
  return { locked: false, newLocation: chooseNew, target: chooseNew ? destination : data?.directory ?? "" };
}

function migrationState(data: RecordingLayoutMigrationStatus | undefined, starting: boolean, startFailed: boolean, observedRunning: boolean) {
  const status = data?.progress.status;
  const running = status === "running" || starting;
  const completed = status === "success" && observedRunning;
  const retryable = status === "partial" || status === "error" || startFailed;
  const hasWork = data !== undefined && (data.fileCount > 0 || retryable);
  return { running, completed, idle: !running && !completed, retryable, hasWork };
}

/** Whether the migration asks for attention, and what the driver has already answered or dismissed. */
function useMigrationPrompt({ compact, data, starting, startFailed, onPrecedenceChange }: {
  compact: boolean; data?: RecordingLayoutMigrationStatus; starting: boolean; startFailed: boolean; onPrecedenceChange?: (active: boolean) => void;
}) {
  const [deferred, setDeferred] = useState(false);
  const [successDismissed, setSuccessDismissed] = useState(false);
  const [observedRunning, setObservedRunning] = useState(false);
  const [choiceOpen, setChoiceOpen] = useState(false);
  const state = migrationState(data, starting, startFailed, observedRunning);
  const { running, completed, idle, hasWork } = state;
  const unanswered = completed ? !successDismissed : hasWork && !deferred;
  const dialogOpen = compact ? choiceOpen && idle : running || unanswered;
  useEffect(() => {
    // A completed server job is not a new notification after reload or remount.
    if (running) { setObservedRunning(true); setSuccessDismissed(false); setDeferred(false); }
  }, [running]);
  useLayoutEffect(() => {
    if (!compact) onPrecedenceChange?.(dialogOpen);
  }, [compact, dialogOpen, onPrecedenceChange]);
  const postpone = () => { if (compact) setChoiceOpen(false); else setDeferred(true); };
  return { ...state, dialogOpen, setChoiceOpen, setSuccessDismissed, postpone };
}

/** Where the organized recordings go: the current folder, or one the driver types or picks. */
function useLocationChoice(data: RecordingLayoutMigrationStatus | undefined, completed: boolean) {
  const [chooseNew, setChooseNew] = useState(false);
  const [destination, setDestination] = useState("");
  const selectDirectory = useSelectRecordingDirectory();
  const [pickerError, setPickerError] = useState(false);
  useEffect(() => {
    if (data?.directory) setDestination(data.directory);
  }, [data?.directory]);
  const location = migrationTarget(data, completed, chooseNew, destination);
  const browse = () => {
    setPickerError(false);
    selectDirectory.mutate(location.target || undefined, {
      onSuccess: ({ directory }) => { if (directory) { setDestination(directory); setChooseNew(true); } },
      onError: () => setPickerError(true),
    });
  };
  return { ...location, selecting: selectDirectory.isPending, pickerError, setChooseNew, setDestination, browse };
}

type MigrationPrompt = ReturnType<typeof useMigrationPrompt>;
type MigrationLocation = ReturnType<typeof useLocationChoice>;

export function RecordingLayoutMigration({ compact = false, row = false, onSuccessDismissed, onPrecedenceChange }: { compact?: boolean; /** The compact form, laid out as a settings row. */ row?: boolean; onSuccessDismissed?: () => void; onPrecedenceChange?: (active: boolean) => void }) {
  const status = useRecordingLayoutMigration();
  const locationId = useId();
  const start = useStartRecordingLayoutMigration();
  const startCount = useIsMutating({ mutationKey: queryKeys.recordingLayoutMigrationStart, exact: true });
  const requestedDirectories = useMutationState({
    filters: { mutationKey: queryKeys.recordingLayoutMigrationStart, status: "pending", exact: true },
    select: (mutation) => typeof mutation.state.variables === "string" ? mutation.state.variables : null,
  });
  const data = status.data;
  const prompt = useMigrationPrompt({ compact, data, starting: startCount > 0, startFailed: start.isError, onPrecedenceChange });
  const location = useLocationChoice(data, prompt.completed);
  const errors = <MigrationErrors checkFailed={status.isError} progress={data?.progress} startError={start.error} />;
  const dialog = <MigrationDialog
    prompt={prompt} location={location} data={data} errors={errors}
    layout={!compact && !prompt.idle ? DOCKED_LAYOUT : CENTERED_LAYOUT}
    folder={data?.destinationDirectory ?? requestedDirectories.at(-1) ?? location.target}
    choice={<LocationChoice id={locationId} radioName={compact ? "layout-target-settings" : "layout-target-prompt"} directory={data?.directory} location={location} running={prompt.running} />}
    onStart={() => start.mutate(location.target, { onSuccess: () => prompt.setChoiceOpen(false) })}
    onCloseSuccess={() => { prompt.setSuccessDismissed(true); onSuccessDismissed?.(); }}
  />;
  if (!compact) return dialog;
  return <MaintenanceSection row={row} status={status} prompt={prompt} selecting={location.selecting} errors={errors}>{dialog}</MaintenanceSection>;
}

/** The settings section hides once the folder is known to need nothing. */
function needsMaintenance({ data, isSuccess }: ReturnType<typeof useRecordingLayoutMigration>, { idle, hasWork }: MigrationPrompt, selecting: boolean): boolean {
  return !isSuccess || !idle || hasWork || Boolean(data?.destinationDirectory) || selecting;
}

function OrganizeButton({ row, retryable, onClick }: { row: boolean; retryable: boolean; onClick: () => void }) {
  return <Button type="button" variant={row ? "default" : "app-primary"} className={row ? "!rounded-full" : undefined} onClick={onClick}>{retryable ? m.recording_layout_migration_retry() : m.recording_layout_migration_action()}</Button>;
}

function MaintenanceSection({ row, status, prompt, selecting, errors, children }: { row: boolean; status: ReturnType<typeof useRecordingLayoutMigration>; prompt: MigrationPrompt; selecting: boolean; errors: ReactNode; children: ReactNode }) {
  const { data } = status;
  const { idle, hasWork, retryable } = prompt;
  if (!needsMaintenance(status, prompt, selecting)) return null;
  const body = <>
    {status.isPending && <p role="status" className="text-sm text-app-text-secondary">{m.recording_layout_migration_checking()}</p>}
    {data && <MaintenanceFacts data={data} idle={idle} />}
    {errors}
    <RunningStatus running={prompt.running} progress={data?.progress} />
    <SuccessStatus completed={prompt.completed} data={data} className="text-xs text-status-success" />
    {idle && hasWork && <OrganizeButton row={row} retryable={retryable} onClick={() => prompt.setChoiceOpen(true)} />}
    {children}
  </>;
  const refresh = { disabled: status.isFetching, onClick: () => void status.refetch() };
  if (row) return <div className="space-y-3">
    <SettingRow id="recording-layout" label={m.recording_layout_migration_title()}>
      <Button type="button" variant="outline" className="!rounded-full" {...refresh}>{m.recording_layout_migration_refresh()}</Button>
    </SettingRow>
    {body}
  </div>;
  return <section className="space-y-3 rounded-lg border border-app-border bg-app-surface-alt/50 p-4" aria-labelledby="recording-layout-migration-maintenance-title">
    <div className="flex flex-wrap items-center justify-between gap-3"><h3 id="recording-layout-migration-maintenance-title" className="text-sm font-semibold">{m.recording_layout_migration_title()}</h3><Button type="button" variant="app-outline" size="app-sm" {...refresh}>{m.recording_layout_migration_refresh()}</Button></div>
    {body}
  </section>;
}

type DialogLayout = { docked: boolean; size: "sm" | "md"; overlay?: string; content: string; header?: string; title?: string; description: string; footer: string };

/** While files are organized the dialog docks in the corner, so the driver can keep using the app. */
const DOCKED_LAYOUT: DialogLayout = {
  docked: true,
  size: "sm",
  overlay: "hidden",
  content: "top-auto left-auto right-4 bottom-4 w-[min(24rem,calc(100%-2rem))] translate-x-0 translate-y-0 gap-3 rounded-lg p-4 shadow-none ring-0",
  description: "break-all font-mono text-app-compact",
  footer: "gap-2",
};
const CENTERED_LAYOUT: DialogLayout = {
  docked: false,
  size: "md",
  content: "w-[calc(100%-2rem)] max-h-[90dvh] overflow-y-auto gap-5 p-5 shadow-none ring-0 sm:p-6",
  header: "gap-3",
  title: "text-app-title font-semibold leading-tight",
  description: "text-app-detail leading-relaxed text-app-text-secondary",
  footer: "sticky bottom-0 z-10 -mx-5 -mb-5 gap-2 border-app-border bg-app-surface-alt px-5 py-4 sm:-mx-6 sm:-mb-6 sm:px-6",
};

function MigrationDialog({ prompt, location, data, layout, folder, errors, choice, onStart, onCloseSuccess }: {
  prompt: MigrationPrompt; location: MigrationLocation; data?: RecordingLayoutMigrationStatus; layout: DialogLayout; folder: string; errors: ReactNode; choice: ReactNode;
  onStart: () => void; onCloseSuccess: () => void;
}) {
  const { running, completed, idle } = prompt;
  return <Dialog open={prompt.dialogOpen} modal={!layout.docked} onOpenChange={(open) => {
    if (!open && idle && !location.selecting) prompt.postpone();
  }}>
    <DialogContent size={layout.size} showCloseButton={false} overlayClassName={layout.overlay} className={layout.content}>
      <MigrationHeader layout={layout} running={running} completed={completed} folder={folder} />
      {!layout.docked && <>
        {data && <p className="text-app-detail text-app-text-secondary">{m.recording_layout_migration_count({ files: data.fileCount, sessions: data.sessionCount })}</p>}
        {choice}
        <FolderPreview target={location.target} />
        <p className="flex items-start gap-2 text-app-compact leading-relaxed text-app-text-secondary"><ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-app-text-muted" />{m.recording_layout_migration_organization()}</p>
      </>}
      {location.pickerError && <p role="alert" className="text-sm text-status-danger">{m.storage_directory_browse_error()}</p>}
      <RunningStatus running={running} progress={data?.progress} showPhase />
      {errors}
      <SuccessStatus completed={completed} data={data} className="text-sm text-status-success" />
      {!running && <DialogFooter className={layout.footer}>
        {completed ? <Button type="button" variant="app-primary" onClick={onCloseSuccess}>{m.common_close()}</Button> : <>
          <Button type="button" variant="app-outline" disabled={location.selecting} onClick={prompt.postpone}>{m.recording_layout_migration_later()}</Button>
          <StartButton retryable={prompt.retryable} newLocation={location.newLocation} disabled={location.selecting || !location.target.trim() || !prompt.hasWork} onStart={onStart} />
        </>}
      </DialogFooter>}
    </DialogContent>
  </Dialog>;
}

function MigrationErrors({ checkFailed, progress, startError }: { checkFailed: boolean; progress?: MigrationProgress; startError: Error | null }) {
  return <>
    {checkFailed && <p role="alert" className="text-sm text-status-danger">{m.recording_layout_migration_check_error()}</p>}
    {progress?.status === "partial" && <p role="alert" className="text-sm text-status-danger">{m.recording_layout_migration_partial({ migrated: progress.migrated, failed: progress.failed })}</p>}
    {(progress?.status === "error" || startError) && <p role="alert" className="text-sm text-status-danger">{startError ? startErrorText(startError) : m.recording_layout_migration_retry_error()}</p>}
  </>;
}

function MigrationHeader({ layout, running, completed, folder }: { layout: DialogLayout; running: boolean; completed: boolean; folder: string }) {
  const openTitle = running ? m.recording_layout_migration_running() : m.recording_layout_migration_title();
  return <DialogHeader className={layout.header}>
    <div className="flex items-center gap-3">
      {!layout.docked && <FolderTree aria-hidden="true" className="size-5 shrink-0 text-app-accent" />}
      <DialogTitle className={layout.title}>{completed ? m.recording_layout_migration_success_title() : openTitle}</DialogTitle>
    </div>
    <DialogDescription className={layout.description}>{layout.docked ? folder : m.recording_layout_migration_description()}</DialogDescription>
  </DialogHeader>;
}

function LocationChoice({ id, radioName, directory, location, running }: { id: string; radioName: string; directory?: string; location: MigrationLocation; running: boolean }) {
  const { target, newLocation, locked, selecting, setChooseNew, setDestination, browse } = location;
  const borderClass = (selected: boolean) => selected ? "border-app-accent bg-app-accent/5" : "border-app-border hover:border-app-border-hover";
  return <fieldset className="space-y-2.5 disabled:opacity-60" disabled={locked || selecting}>
    <legend className="mb-3 text-app-detail font-medium">{m.recording_layout_migration_location_label()}</legend>
    <label className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors ${borderClass(!newLocation)}`}>
      <LocationRadio name={radioName} label={m.recording_layout_migration_keep_location()} help={m.recording_layout_migration_keep_location_help()} helpId={`${id}-keep-description`} checked={!newLocation} onSelect={() => setChooseNew(false)}>
        <span className="block break-all font-mono text-app-compact leading-relaxed text-app-text-muted">{directory}</span>
      </LocationRadio>
    </label>
    <div className={`rounded-md border transition-colors ${borderClass(newLocation)}`}>
      <label className="flex cursor-pointer items-start gap-3 p-3">
        <LocationRadio name={radioName} label={m.recording_layout_migration_choose_location()} help={m.recording_layout_migration_choose_location_help()} helpId={`${id}-move-description`} checked={newLocation} onSelect={() => setChooseNew(true)} />
      </label>
      {newLocation && <div className="space-y-2 border-t border-app-border p-3">
        <label htmlFor={`${id}-destination`} className="text-app-compact font-medium">{m.storage_directory_path_label()}</label>
        <div className="flex flex-col gap-2 sm:flex-row"><Input id={`${id}-destination`} aria-label={m.storage_directory_path_label()} className="min-w-0 flex-1 font-mono text-app-compact" value={target} disabled={locked || selecting} onChange={(event) => setDestination(event.target.value)} autoComplete="off" />
          {!locked && <Button type="button" variant="app-outline" size="app-sm" disabled={selecting || running} onClick={browse}><FolderInput aria-hidden="true" className="size-4" />{selecting ? m.common_loading() : m.storage_directory_browse()}</Button>}</div>
        <p className="text-app-compact leading-relaxed text-app-text-muted">{m.storage_directory_native_picker_hint()}</p>
      </div>}
    </div>
  </fieldset>;
}

function LocationRadio({ name, label, help, helpId, checked, onSelect, children }: { name: string; label: string; help: string; helpId: string; checked: boolean; onSelect: () => void; children?: ReactNode }) {
  return <>
    <input type="radio" aria-label={label} aria-describedby={helpId} className="mt-0.5 size-4 shrink-0 accent-app-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent" name={name} checked={checked} onChange={onSelect} />
    <span className="min-w-0 space-y-1"><span className="block text-app-detail font-medium">{label}</span><span id={helpId} className="block text-app-compact leading-relaxed text-app-text-secondary">{help}</span>{children}</span>
  </>;
}

function FolderPreview({ target }: { target: string }) {
  const previews = previewRecordingDirectories(target);
  if (!previews) return null;
  return <div className="space-y-3 border-t border-app-border pt-4"><p className="text-app-detail font-medium">{m.recording_layout_migration_preview()}</p><div className="grid gap-3 sm:grid-cols-2">
    <PreviewedFolder label={m.recording_layout_migration_your_recordings()} path={previews.own} />
    <PreviewedFolder label={m.recording_layout_migration_other_recordings()} path={previews.others} />
  </div></div>;
}

function PreviewedFolder({ label, path }: { label: string; path: string }) {
  return <div className="flex min-w-0 items-start gap-2"><Folder aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-app-text-muted" /><div className="min-w-0 space-y-1"><p className="text-app-compact text-app-text-secondary">{label}</p><code className="block break-all font-mono text-app-compact text-app-text">{path}</code></div></div>;
}

/** The dialog also names the phase; the settings section shows only the count. */
function RunningStatus({ running, progress, showPhase = false }: { running: boolean; progress?: MigrationProgress; showPhase?: boolean }) {
  if (!running) return null;
  if (progress?.phase === "waiting-for-session") return <p role="status" className="text-xs text-app-text-muted">{m.recording_layout_migration_waiting_for_session()}</p>;
  return <>
    {showPhase && <p className="text-xs text-app-text-muted">{progress?.phase === "relocating" ? m.storage_directory_phase_copying() : m.recording_layout_migration_running()}</p>}
    {progress && progress.total > 0 && <Progress done={progress.done} total={progress.total} />}
  </>;
}

function StartButton({ retryable, newLocation, disabled, onStart }: { retryable: boolean; newLocation: boolean; disabled: boolean; onStart: () => void }) {
  const startLabel = newLocation ? m.recording_layout_migration_move_action() : m.recording_layout_migration_action();
  return <Button type="button" variant="app-primary" className="w-full sm:w-auto" disabled={disabled} onClick={onStart}>
    {retryable ? m.recording_layout_migration_retry() : startLabel}
    {!retryable && <ArrowRight aria-hidden="true" className="size-4" />}
  </Button>;
}

function MaintenanceFacts({ data, idle }: { data: RecordingLayoutMigrationStatus; idle: boolean }) {
  return <>
    {data.destinationDirectory && <p className="break-all font-mono text-xs text-app-text-muted">{data.destinationDirectory}</p>}
    {data.fileCount > 0 && idle && <p className="text-sm text-app-text-secondary">{m.recording_layout_migration_count({ files: data.fileCount, sessions: data.sessionCount })}</p>}
  </>;
}

function SuccessStatus({ completed, data, className }: { completed: boolean; data?: RecordingLayoutMigrationStatus; className: string }) {
  if (!completed || !data) return null;
  return <p role="status" className={className}>{m.recording_layout_migration_success({ migrated: data.progress.migrated })}</p>;
}

function Progress({ done, total }: { done: number; total: number }) {
  const percent = Math.min(100, Math.round(done / total * 100));
  return <div className="space-y-2"><p role="status" className="text-xs text-app-text-muted">{m.recording_layout_migration_progress({ done, total })}</p><div role="progressbar" aria-label={m.recording_layout_migration_progress_label()} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-valuetext={`${percent}%`} className="h-1.5 overflow-hidden rounded-full bg-app-progress-track"><div className="h-full bg-app-accent transition-all" style={{ width: `${percent}%` }} /></div></div>;
}
