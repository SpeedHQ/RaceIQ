import * as m from "@raceiq/client-platform/messages";
import type { DriverProfileOverview, DriverTrait } from "@raceiq/shared/racing/driver-profile/overview";
import { detectorLabel } from "./detector-labels";
import { formatNumber, traitName } from "./format";
import { ProfileCard } from "./ProfileCard";

function strengthCopy(delta: number | null): string {
  if (delta === null) return m.driver_new();
  if (delta === 0) return m.driver_strength_unchanged();
  const points = formatNumber(Math.abs(delta));
  if (delta > 0) return delta === 1 ? m.driver_strength_up_one() : m.driver_strength_up_other({ points });
  return delta === -1 ? m.driver_strength_down_one() : m.driver_strength_down_other({ points });
}

function nextCopy({ topDetector }: DriverTrait): string | null {
  if (!topDetector) return null;
  return m.driver_finding_on_laps({ finding: detectorLabel(topDetector.id), affected: formatNumber(topDetector.lapsAffected), total: formatNumber(topDetector.lapsChecked) });
}

function FocusCard({ title, trait, copy, empty }: { title: string; trait: DriverTrait | undefined; copy: string | null; empty: string }) {
  return (
    <ProfileCard title={title}>
      {trait ? (
        <>
          <p className="mt-3 flex items-baseline justify-between gap-3 text-app-text">
            <span className="text-base font-semibold">{traitName(trait.id)}</span>
            <span className="text-2xl font-semibold tabular-nums">{trait.current.score === null ? "—" : formatNumber(trait.current.score)}</span>
          </p>
          {copy && <p className="mt-1 text-sm text-app-text-muted">{copy}</p>}
        </>
      ) : (
        <p className="mt-3 text-sm text-app-text-muted">{empty}</p>
      )}
    </ProfileCard>
  );
}

export function FocusCards({ overview }: { overview: DriverProfileOverview }) {
  const strength = overview.traits.find((trait) => trait.id === overview.strength);
  const next = overview.traits.find((trait) => trait.id === overview.next);
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(13rem,100%),1fr))] gap-3">
      <FocusCard title={m.driver_strength()} trait={strength} copy={strength ? strengthCopy(strength.delta) : null} empty={m.driver_strength_empty()} />
      <FocusCard title={m.driver_next_focus()} trait={next} copy={next ? nextCopy(next) : null} empty={m.driver_next_empty()} />
    </div>
  );
}
