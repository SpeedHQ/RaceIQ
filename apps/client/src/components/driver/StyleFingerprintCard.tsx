import * as m from "@raceiq/client-platform/messages";
import type { DriverProfileOverview, DriverTrait, DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";
import { PILL } from "../chats/styles";
import { findingLine } from "./finding-text";
import { changeText, formatNumber, traitName } from "./format";
import { ProfileCard } from "./ProfileCard";
import { SizeOf } from "./SizeOf";
import { TraitRadar } from "./TraitRadar";

export interface DriverBackfillState {
  running: boolean;
  processed: number;
  failed: boolean;
  onStart: () => void;
}

function nextLine(trait: DriverTrait): string {
  const cause = trait.findings.find((finding) => finding.affectsScore);
  return cause ? findingLine(cause) : changeText(trait.delta);
}

function Focus({ title, trait, line, empty }: { title: string; trait: DriverTrait | undefined; line: (trait: DriverTrait) => string; empty: string }) {
  return (
    <div className="min-w-0">
      <h3 className="text-app-detail text-app-text-muted">{title}</h3>
      <p className="flex items-baseline justify-between gap-3 text-app-heading font-semibold text-app-text">
        <span className="min-w-0 hyphens-auto [overflow-wrap:anywhere]">{trait ? traitName(trait.id) : "—"}</span>
        {trait?.current.score != null && <span className="tabular-nums">{formatNumber(trait.current.score)}</span>}
      </p>
      <p className="mt-0.5 text-app-detail text-app-text-muted">{trait ? line(trait) : empty}</p>
    </div>
  );
}

function Coverage({ coverage, backfill }: { coverage: DriverProfileOverview["coverage"]; backfill: DriverBackfillState }) {
  const counted = coverage.eligibleLaps === 0 ? m.driver_coverage_none() : m.driver_coverage({ analysed: formatNumber(coverage.analysedLaps), eligible: formatNumber(coverage.eligibleLaps) });
  const progress = m.driver_backfill_progress({ count: formatNumber(backfill.processed) });
  const failure = m.driver_backfill_failed();
  const waiting = coverage.analysedLaps < coverage.eligibleLaps || backfill.running || backfill.failed;
  const action = m.driver_analyse_remaining();
  return (
    <div className="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-3.5 text-app-detail text-app-text-muted">
      <div className="grid min-w-40 flex-1 items-center">
        {backfill.failed && !backfill.running ? (
          <p role="alert" className="text-status-danger [grid-area:1/1]">{failure}</p>
        ) : (
          <p role="status" className="tabular-nums [grid-area:1/1]">{backfill.running ? progress : counted}</p>
        )}
        <SizeOf texts={[counted, progress, failure]} />
      </div>
      {waiting ? (
        <button type="button" className={`${PILL} disabled:cursor-default disabled:text-app-text-muted disabled:hover:bg-app-selected`} onClick={backfill.onStart} disabled={backfill.running}>
          {action}
        </button>
      ) : (
        <span aria-hidden="true" data-text={action} className={`invisible before:content-[attr(data-text)] ${PILL}`} />
      )}
    </div>
  );
}

/** Without `overview` the card keeps its frame while the profile loads. */
export function StyleFingerprintCard({ overview, chosen, onChoose, backfill }: { overview: DriverProfileOverview | null; chosen: DriverTraitId | null; onChoose: (id: DriverTraitId) => void; backfill: DriverBackfillState }) {
  const find = (id: DriverTraitId | null | undefined) => overview?.traits.find((trait) => trait.id === id);
  return (
    <ProfileCard title={m.driver_style_fingerprint()} className="@min-[768px]/workspace:col-start-1 @min-[768px]/workspace:row-start-1">
      <TraitRadar traits={overview?.traits ?? null} chosen={chosen} onChoose={onChoose} />
      {overview ? (
        <>
          <div className="mt-2 grid grid-cols-2 gap-x-[22px]">
            <Focus title={m.driver_strength()} trait={find(overview.strength)} line={(trait) => changeText(trait.delta)} empty={m.driver_strength_empty()} />
            <Focus title={m.driver_next_focus()} trait={find(overview.next)} line={nextLine} empty={m.driver_next_empty()} />
          </div>
          <Coverage coverage={overview.coverage} backfill={backfill} />
        </>
      ) : (
        <div className="min-h-[138px]" />
      )}
    </ProfileCard>
  );
}
