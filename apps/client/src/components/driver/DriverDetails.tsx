import * as m from "@raceiq/client-platform/messages";
import type { DriverProfileOverview } from "@raceiq/shared/racing/driver-profile/overview";
import type { DriverFingerprint } from "@raceiq/backend/driver-profile/fingerprint";
import type { DriverProfileRun } from "../../hooks/driver-profile";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import type { CornerRepeatabilityState } from "./corner-repeatability";
import { CornerRepeatabilityCard } from "./CornerRepeatabilityCard";
import { DetailsPanel } from "./DetailsPanel";
import { formatDate, formatNumber } from "./format";
import { runStatusLabel } from "./run-status";
import { SectionError } from "./SectionError";
import { StyleGauges } from "./StyleGauges";

export interface DriverDetailsState {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fingerprint: DriverFingerprint | null;
  failed: boolean;
  onRetry: () => void;
  corners: CornerRepeatabilityState;
  runHistory: DriverProfileRun[];
}

function formatConfidence(value: string): string {
  return value === "very-low" ? m.driver_very_low_confidence() : m.driver_confidence({ level: value });
}

function RunHistory({ runs }: { runs: DriverProfileRun[] }) {
  return (
    <DetailsPanel title={m.driver_run_history()} aside={<span className="text-app-detail text-app-text-muted">{runs.length === 1 ? m.driver_run_count_one() : m.driver_run_count_other({ count: formatNumber(runs.length) })}</span>}>
      {runs.length === 0 ? (
        <p className="mt-3 text-app-detail text-app-text-muted">{m.driver_no_ai_runs()}</p>
      ) : (
        <ul className="mt-3 space-y-2 text-app-detail text-app-text-muted">
          {runs.map((run) => (
            <li key={run.id} className="flex items-center justify-between gap-3">
              <span>{formatDate(run.createdAt)}</span>
              <span className="rounded-full bg-app-selected px-2 py-1">{runStatusLabel(run.status)}</span>
            </li>
          ))}
        </ul>
      )}
    </DetailsPanel>
  );
}

function Measurements({ fingerprint }: { fingerprint: DriverFingerprint }) {
  return (
    <>
      <DetailsPanel title={m.driver_driving_style()} aside={<span className="text-app-detail text-app-text-muted">{`${m.driver_latest_30_laps()} · ${formatConfidence(fingerprint.confidence)}`}</span>}>
        <p className="mt-1 text-app-detail text-app-text-muted">{m.driver_telemetry_measurement_note()}</p>
        {fingerprint.style ? <StyleGauges style={fingerprint.style} /> : <p className="mt-4 text-app-detail text-app-text-muted">{m.driver_more_laps_for_style()}</p>}
      </DetailsPanel>
      <DetailsPanel title={m.driver_data_caveats()}>
        {fingerprint.notes.length === 0 ? (
          <p className="mt-3 text-app-detail text-app-text-muted">{m.driver_no_data_caveats()}</p>
        ) : (
          <ul className="mt-3 space-y-2 text-app-detail text-app-text-muted">
            {fingerprint.notes.slice(0, 4).map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
      </DetailsPanel>
    </>
  );
}

function PeriodNote({ windows, coverage }: Pick<DriverProfileOverview, "windows" | "coverage">) {
  return <DialogDescription className="text-app-detail text-app-text-muted">{m.driver_comparison_caption({ from: formatDate(windows.current.from), analysed: formatNumber(coverage.analysedLaps), eligible: formatNumber(coverage.eligibleLaps) })}</DialogDescription>;
}

export function DriverDetails({ open, onOpenChange, overview, fingerprint, failed, onRetry, corners, runHistory }: DriverDetailsState & { overview: DriverProfileOverview | null }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" overlayClassName="bg-app-bg/60" className="rounded-app-card border-0 bg-app-card p-[22px]">
        <DialogHeader>
          <DialogTitle className="text-app-title font-semibold">{m.driver_details()}</DialogTitle>
          {overview && <PeriodNote windows={overview.windows} coverage={overview.coverage} />}
        </DialogHeader>
        {fingerprint ? (
          <Measurements fingerprint={fingerprint} />
        ) : failed ? (
          <SectionError message={m.driver_details_failed()} onRetry={onRetry} />
        ) : (
          <p role="status" className="text-app-text-muted">{m.driver_loading_measured_profile()}</p>
        )}
        <CornerRepeatabilityCard corners={corners} />
        <RunHistory runs={runHistory} />
      </DialogContent>
    </Dialog>
  );
}
