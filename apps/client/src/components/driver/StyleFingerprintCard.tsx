import * as m from "@raceiq/client-platform/messages";
import type { DriverProfileOverview } from "@raceiq/shared/racing/driver-profile/overview";
import { Button } from "@raceiq/client-ui/button";
import { formatDate, formatNumber, reasonText, traitName, traitSpoken } from "./format";
import { ProfileCard } from "./ProfileCard";
import { SectionError } from "./SectionError";
import { TraitRadar } from "./TraitRadar";

export interface DriverBackfillState {
  running: boolean;
  processed: number;
  failed: boolean;
  onStart: () => void;
}

export function StyleFingerprintCard({ overview, backfill }: { overview: DriverProfileOverview; backfill: DriverBackfillState }) {
  const { traits, coverage, windows } = overview;
  const measured = traits.filter((trait) => trait.current.score !== null);
  const unmeasured = traits.filter((trait) => trait.current.score === null);
  const showGraph = measured.length >= 3;
  const remaining = coverage.analysedLaps < coverage.eligibleLaps;
  return (
    <ProfileCard title={m.driver_style_fingerprint()}>
      {coverage.analysedLaps === 0 && coverage.eligibleLaps > 0 && <p className="mt-3 text-sm text-app-text">{m.driver_analyse_prompt()}</p>}
      {showGraph && <TraitRadar traits={measured} />}
      <ul className={showGraph ? "sr-only" : "mt-3 space-y-2 text-sm text-app-text"}>
        {traits.map((trait) => (
          <li key={trait.id}>{traitSpoken(trait)}</li>
        ))}
      </ul>
      {showGraph && unmeasured.length > 0 && (
        <ul className="mt-2 space-y-1 text-center text-xs text-app-text-muted" aria-hidden="true">
          {unmeasured.map((trait) => (
            <li key={trait.id}>{m.driver_trait_summary_unmeasured({ trait: traitName(trait.id), reason: reasonText(trait) })}</li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-app-text-muted">
        {m.driver_comparison_caption({ from: formatDate(windows.current.from), analysed: formatNumber(coverage.analysedLaps), eligible: formatNumber(coverage.eligibleLaps) })}
      </p>
      {(remaining || backfill.running || backfill.failed) && (
        <div className="mt-3 flex flex-col items-start gap-2">
          {backfill.failed && <SectionError message={m.driver_backfill_failed()} />}
          <Button type="button" variant="app-outline" size="app-sm" onClick={backfill.onStart} disabled={backfill.running}>
            {m.driver_analyse_remaining()}
          </Button>
        </div>
      )}
      <p role="status" aria-live="polite" className="mt-2 text-xs text-app-text-muted empty:mt-0">
        {backfill.running ? m.driver_backfill_progress({ count: formatNumber(backfill.processed) }) : ""}
      </p>
    </ProfileCard>
  );
}
