import { m } from "@raceiq/client-platform/messages";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { Star } from "lucide-react";
import type { ReactNode } from "react";
import { FOCUS } from "@/components/logbook/styles";
import { Segments } from "./Segments";
import type { LapFilters, LapOwner } from "./start-laps";

const ANY = "any";
const PILL = `flex h-[38px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-4 text-app-detail font-medium whitespace-nowrap ${FOCUS}`;

function FilterPill({ on, onChange, children }: { on: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  return <button type="button" aria-pressed={on} onClick={() => onChange(!on)} className={`${PILL} ${on ? "bg-app-text text-app-on-filled" : "bg-app-card text-app-text hover:bg-app-card-raised"}`}>{children}</button>;
}

/** Shown while there is something to choose from, or a choice to undo. */
function FilterSelect({ label, allLabel, value, options, onChange }: { label: string; allLabel: string; value: string | null; options: { value: string; label: string }[]; onChange: (value: string | null) => void }) {
  if (options.length < 2 && value === null) return null;
  return (
    <div className="w-[9.375rem] min-w-0 max-w-full grow @5xl/workspace:grow-0 [&_input]:text-ellipsis">
      <SearchSelect ariaLabel={label} value={value ?? ANY} onChange={(next) => onChange(next && next !== ANY ? next : null)} options={[{ value: ANY, label: allLabel }, ...options]}
        className="h-[38px] rounded-full border-transparent bg-app-card pl-1.5 hover:bg-app-card-raised dark:bg-app-card [&_input]:text-app-detail" />
    </div>
  );
}

const distinct = (values: (string | null | undefined)[]) => [...new Set(values.filter((value): value is string => !!value))];

export function StartFilters({ laps, carNames, owner, onOwnerChange, filters, onFiltersChange, onOpponents }: {
  /** The laps of the chosen track and owner. */
  laps: readonly LapMeta[];
  carNames: Map<string, string>;
  owner: LapOwner;
  onOwnerChange: (owner: LapOwner) => void;
  filters: LapFilters;
  onFiltersChange: (filters: LapFilters) => void;
  /** Opens the choice of a race opponent's lap, in games that record opponents. */
  onOpponents?: () => void;
}) {
  const change = (part: Partial<LapFilters>) => onFiltersChange({ ...filters, ...part });
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Segments label={m.compare_start_owner()} value={owner} onChange={onOwnerChange} className="h-[38px] bg-app-card"
        options={[["mine", m.sessions_tab_mine()], ["others", m.sessions_tab_others()], ["all", m.browser_all()]]} />
      {onOpponents && <button type="button" onClick={onOpponents} className={`${PILL} bg-app-card text-app-text hover:bg-app-card-raised`}>{m.compare_reference_opponents()}</button>}
      <FilterPill on={filters.favorites} onChange={(favorites) => change({ favorites })}><Star aria-hidden="true" className="size-3.5 fill-current" />{m.compare_start_favorites()}</FilterPill>
      <FilterPill on={filters.clean} onChange={(clean) => change({ clean })}>{m.home_insights_clean_title()}</FilterPill>
      <FilterPill on={filters.notes} onChange={(notes) => change({ notes })}>{m.compare_start_with_notes()}</FilterPill>
      <FilterSelect label={m.label_car()} allLabel={m.catalog_filter_all_cars()} value={filters.carId} onChange={(carId) => change({ carId })}
        options={distinct(laps.map((lap) => lap.carId)).map((id) => ({ value: id, label: carNames.get(id) || `${m.compare_car_fallback()} ${id}` }))} />
      <FilterSelect label={m.accsetup_setup()} allLabel={m.compare_start_all_setups()} value={filters.tuneName} onChange={(tuneName) => change({ tuneName })}
        options={distinct(laps.map((lap) => lap.tuneName)).map((name) => ({ value: name, label: name }))} />
    </div>
  );
}
