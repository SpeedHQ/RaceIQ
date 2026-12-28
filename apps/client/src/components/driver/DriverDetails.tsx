import * as m from "@raceiq/client-platform/messages";
import type { DriverFingerprint } from "@raceiq/backend/driver-profile/fingerprint";
import type { DriverProfileRun } from "../../hooks/driver-profile";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@raceiq/client-ui/collapsible";
import type { CornerRepeatabilityState } from "./corner-repeatability";
import { CornerRepeatabilityCard } from "./CornerRepeatabilityCard";
import { formatDate, formatNumber } from "./format";
import { ProfileCard } from "./ProfileCard";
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
    <ProfileCard title={m.driver_run_history()} aside={<span className="text-xs text-app-text-muted">{runs.length === 1 ? m.driver_run_count_one() : m.driver_run_count_other({ count: formatNumber(runs.length) })}</span>}>
      {runs.length === 0 ? (
        <p className="mt-3 text-xs text-app-text-muted">{m.driver_no_ai_runs()}</p>
      ) : (
        <ul className="mt-3 space-y-2 text-xs text-app-text-muted">
          {runs.map((run) => (
            <li key={run.id} className="flex items-center justify-between gap-3">
              <span>{formatDate(run.createdAt)}</span>
              <span className="rounded-full bg-app-surface-alt px-2 py-1">{runStatusLabel(run.status)}</span>
            </li>
          ))}
        </ul>
      )}
    </ProfileCard>
  );
}

function Measurements({ fingerprint }: { fingerprint: DriverFingerprint }) {
  return (
    <>
      <ProfileCard title={m.driver_driving_style()} aside={<span className="text-xs text-app-text-muted">{`${m.driver_latest_30_laps()} · ${formatConfidence(fingerprint.confidence)}`}</span>}>
        <p className="mt-1 text-xs text-app-text-muted">{m.driver_telemetry_measurement_note()}</p>
        {fingerprint.style ? <StyleGauges style={fingerprint.style} /> : <p className="mt-4 text-xs text-app-text-muted">{m.driver_more_laps_for_style()}</p>}
      </ProfileCard>
      <ProfileCard title={m.driver_data_caveats()}>
        {fingerprint.notes.length === 0 ? (
          <p className="mt-3 text-xs text-app-text-muted">{m.driver_no_data_caveats()}</p>
        ) : (
          <ul className="mt-3 space-y-2 text-xs text-app-text-muted">
            {fingerprint.notes.slice(0, 4).map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
      </ProfileCard>
    </>
  );
}

export function DriverDetails({ open, onOpenChange, fingerprint, failed, onRetry, corners, runHistory }: DriverDetailsState) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="rounded-xl border border-app-border">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-4 py-3 text-left text-sm font-semibold text-app-text focus-visible:ring-1 focus-visible:ring-app-accent">
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        {m.driver_details()}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="grid gap-3 p-3 pt-0 @5xl/workspace:grid-cols-2">
          {fingerprint ? (
            <Measurements fingerprint={fingerprint} />
          ) : failed ? (
            <SectionError message={m.driver_details_failed()} onRetry={onRetry} />
          ) : (
            <p className="p-3 text-sm text-app-text-muted">{m.driver_loading_measured_profile()}</p>
          )}
          <div className="min-w-0 @5xl/workspace:col-span-2">
            <CornerRepeatabilityCard corners={corners} />
          </div>
          <RunHistory runs={runHistory} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
