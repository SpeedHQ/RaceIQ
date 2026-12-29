import { m } from "@raceiq/client-platform/messages";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@raceiq/client-ui/dialog";
import type { ReactNode } from "react";

/** The button and window of the overview. `disabledReason` says why it cannot be opened yet. */
export function CompareOverviewDialog({ open, onOpenChange, disabledReason, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabledReason: string | null;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger disabled={disabledReason != null} title={disabledReason ?? undefined} aria-describedby={disabledReason ? "compare-overview-hint" : undefined}
        className="shrink-0 rounded-sm border border-app-border px-3 py-2 text-app-label text-app-text-secondary hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent disabled:cursor-not-allowed disabled:opacity-50">
        {m.compare_overview_title()}
      </DialogTrigger>
      {disabledReason && <span id="compare-overview-hint" className="sr-only">{disabledReason}</span>}
      {open && (
        <DialogContent size="wide" className="flex max-h-[90vh] flex-col gap-0 overflow-hidden bg-app-bg p-0">
          <DialogHeader className="shrink-0 border-b border-app-border px-4 py-3 pr-12 sm:px-6">
            <DialogTitle className="text-app-subtext font-semibold">{m.compare_overview_title()}</DialogTitle>
            <DialogDescription className="text-app-caption text-app-text-muted">{m.compare_overview_scope()}</DialogDescription>
          </DialogHeader>
          <div data-overview-scroll="" className="min-h-0 overflow-y-auto">
            {children}
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
