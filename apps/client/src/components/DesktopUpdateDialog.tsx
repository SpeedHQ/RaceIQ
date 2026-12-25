import { X } from "lucide-react";
import { useState } from "react";
import { ReleaseNotes } from "@/components/ReleaseNotes";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { client } from "@/lib/rpc";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { telemetryStore, useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";

const STEPS = ["downloading", "finishing", "restarting"] as const;
type Step = (typeof STEPS)[number];

function StepIndicator({ step, current }: { step: Step; current: Step }) {
  const isActive = step === current;
  const isDone = STEPS.indexOf(current) > STEPS.indexOf(step);
  const labels: Record<Step, string> = {
    downloading: m.label_download(),
    finishing: m.desktop_update_step_finish(),
    restarting: m.desktop_update_step_install_restart(),
  };
  return (
    <div className="flex items-center gap-2">
      <div
        className={`h-6 w-6 shrink-0 rounded-full flex items-center justify-center text-xs font-bold transition-colors ${
          isDone ? "bg-status-success text-app-on-filled" : isActive ? "bg-app-accent text-app-on-filled" : "bg-app-surface-alt text-app-text-muted"
        }`}
      >
        {isDone ? "✓" : STEPS.indexOf(step) + 1}
      </div>
      <span className={`text-xs font-medium ${isActive ? "text-app-text" : isDone ? "text-status-success" : "text-app-text-muted"}`}>{labels[step]}</span>
    </div>
  );
}

function stepForStage(stage: string): Step {
  // The host reports "installing" before it stops the backend; the installer only runs once the connection is lost.
  if (stage === "installing") return "finishing";
  return stage === "downloading" ? "downloading" : "restarting";
}

function UpdateProgressSteps({ step, percent }: { step: Step; percent: number }) {
  return (
    <>
      <div className="flex items-center justify-between">
        {STEPS.map((s, i) => (
          <div key={s} className="flex items-center">
            <StepIndicator step={s} current={step} />
            {i < STEPS.length - 1 && <div className={`w-8 h-px mx-2 ${STEPS.indexOf(step) > i ? "bg-status-success" : "bg-app-border"}`} />}
          </div>
        ))}
      </div>
      {step === "downloading" && (
        <div className="space-y-2">
          <div className="h-2 rounded-full bg-app-progress-track overflow-hidden">
            <div className="h-full rounded-full bg-app-accent transition-all duration-300" style={{ width: `${percent}%` }} />
          </div>
          <p className="text-xs text-app-text-muted text-center">
            {m.desktop_update_downloading()} {percent}%
          </p>
        </div>
      )}
      {step === "finishing" && <p className="text-xs text-app-text-muted text-center animate-pulse">{m.desktop_update_finishing()}</p>}
      {step === "restarting" && <p className="text-xs text-app-text-muted text-center animate-pulse">{m.desktop_update_restarting()}</p>}
    </>
  );
}

/** Update dialog for the native desktop app: the app downloads the update, shuts the backend down, then installs and relaunches. */
export function DesktopUpdateDialog({ version, currentVersion, release, onClose }: { version: string; currentVersion: string; release: { notes: string | null; date: string | null } | null; onClose: () => void }) {
  const updateProgress = useTelemetryStore((s) => s.updateProgress);
  const [error, setError] = useState<string | null>(null);

  const step = updateProgress ? stepForStage(updateProgress.stage) : null;
  const percent = updateProgress?.percent ?? 0;

  const handleInstall = async () => {
    setError(null);
    telemetryStore.actions.setUpdateProgress({ stage: "downloading", percent: 0 });
    try {
      const res = await client.api.update.apply.$post();
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `${m.update_failed_status()} (${res.status})`);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : m.update_failed());
      telemetryStore.actions.setUpdateProgress(null);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !step) onClose();
      }}
    >
      <DialogContent size="md" showCloseButton={false} overlayClassName="bg-app-bg/60" className="max-h-[90vh] overflow-y-auto gap-0 bg-app-bg p-0">
        <DialogHeader className="flex flex-row items-center justify-between gap-0 border-b border-app-border px-5 py-4">
          <DialogTitle className="text-sm font-semibold text-app-text">{step ? m.update_title_updating() : m.update_title_available()}</DialogTitle>
          {!step && (
            <Button variant="close-action" size="icon-sm" onClick={onClose} aria-label={m.common_close()}>
              <X className="size-4" />
            </Button>
          )}
        </DialogHeader>

        <div className="px-5 py-5 space-y-5">
          {!step && !error && (
            <>
              <div className="space-y-1">
                <p className="text-sm text-app-text-secondary">
                  RaceIQ <span className="font-mono text-app-accent">v{version}</span> {m.update_ready_suffix()}
                </p>
                <p className="text-xs text-app-text-muted">
                  {m.updates_current_version()} <span className="font-mono">v{currentVersion}</span>
                </p>
              </div>
              {release?.notes && (
                <div className="max-h-52 overflow-y-auto">
                  {release.date && (
                    <p className="mb-1 text-xs text-app-text-muted">{new Date(release.date).toLocaleDateString(getLocale(), { year: "numeric", month: "short", day: "numeric" })}</p>
                  )}
                  <ReleaseNotes notes={release.notes} />
                </div>
              )}
              <div className="flex justify-end gap-3">
                <Button variant="app-primary" size="app-md" onClick={handleInstall}>
                  {m.label_install_update()}
                </Button>
                <Button variant="app-outline" size="app-md" onClick={onClose}>
                  {m.update_later()}
                </Button>
              </div>
            </>
          )}

          {error && (
            <>
              <p className="text-sm text-status-danger">{error}</p>
              <div className="flex justify-end gap-3">
                <Button variant="app-primary" size="app-md" onClick={handleInstall}>
                  {m.label_retry()}
                </Button>
                <Button variant="app-outline" size="app-md" onClick={onClose}>
                  {m.common_close()}
                </Button>
              </div>
            </>
          )}

          {step && <UpdateProgressSteps step={step} percent={percent} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}
