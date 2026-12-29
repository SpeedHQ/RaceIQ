import { m } from "@raceiq/client-platform/messages";
import { localizeChatGptRecovery } from "@raceiq/client-platform/settings/chatgpt-recovery";
import { Button } from "@raceiq/client-ui/button";
import { LoaderCircle, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { useId, useRef } from "react";
import { OutdatedReportNotice } from "./outdated-report-notice";
import type { Report } from "./useReport";

const ICON_BUTTON = "size-9 !rounded-full text-app-text-secondary hover:bg-app-selected hover:text-app-text data-disabled:opacity-50";

/** The button in a page that runs an AI report and, once there is one, opens it. */
export function ReportButton({ report, configured, runLabel, runningLabel, finished, onRun }: {
  report: Omit<Report<unknown>, "run" | "forget">;
  /** False while no AI provider is set up. Running then opens the AI settings. */
  configured: boolean;
  runLabel: string;
  runningLabel: string;
  /** Opens and deletes a finished report. Left out where the report itself takes the place of the button. */
  finished?: { openLabel: string; deleteLabel: string; deleteConfirmation: string; onOpen: () => void };
  onRun: (regenerate: boolean) => void;
}) {
  const { loading, deleting, error, outdated, remove } = report;
  const main = useRef<HTMLButtonElement>(null);
  const setupNote = useId();
  const ready = report.report === null ? undefined : finished;
  const starting = loading && !ready;
  const needsSetup = !configured && !ready;
  const busy = loading || deleting;
  const Icon = starting ? LoaderCircle : error && !ready ? RefreshCw : Sparkles;

  return (
    <div className="flex min-w-0 max-w-full flex-col items-start gap-2">
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
        <Button ref={main} variant="app-ghost" onClick={() => (ready ? ready.onOpen() : onRun(false))} disabled={starting} focusableWhenDisabled aria-describedby={needsSetup ? setupNote : undefined}
          className="h-11 gap-2 !rounded-full border-transparent bg-app-text px-5 text-app-subtext font-semibold text-app-card hover:bg-app-text-secondary hover:text-app-card data-disabled:opacity-60">
          <Icon aria-hidden="true" className={starting ? "motion-safe:animate-spin" : undefined} />
          {ready ? ready.openLabel : error ? m.label_retry() : runLabel}
        </Button>
        {ready && <>
          <Button variant="app-ghost" size="icon" onClick={() => onRun(true)} disabled={busy} focusableWhenDisabled title={m.label_regenerate()} aria-label={m.label_regenerate()} className={ICON_BUTTON}>
            <RefreshCw aria-hidden="true" />
          </Button>
          <Button variant="app-ghost" size="icon" disabled={busy} title={ready.deleteLabel} aria-label={ready.deleteLabel} className={ICON_BUTTON}
            onClick={() => {
              if (!window.confirm(ready.deleteConfirmation)) return;
              // This button goes away with the report.
              main.current?.focus();
              void remove();
            }}>
            <Trash2 aria-hidden="true" />
          </Button>
        </>}
        <span role="status" className="px-2 text-app-subtext text-app-text-secondary empty:hidden">{loading ? runningLabel : ""}</span>
        {needsSetup && <span id={setupNote} className="px-2 text-app-subtext text-app-text-secondary">{m.label_ai_not_set_up()}</span>}
      </div>
      {error && (
        <div role="alert" className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-app-subtext text-status-danger">
          <span className="min-w-0 wrap-anywhere">{localizeChatGptRecovery(error) ?? error}</span>
          {ready && <Button variant="app-outline" size="app-sm" onClick={() => onRun(true)}>{m.label_retry()}</Button>}
        </div>
      )}
      {ready && outdated && <OutdatedReportNotice reason={outdated.reason} onRegenerate={() => onRun(true)} disabled={busy} className="max-w-[34em]" />}
    </div>
  );
}
