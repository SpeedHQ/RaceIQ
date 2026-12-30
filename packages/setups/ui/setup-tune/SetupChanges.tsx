import { MoveRight } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { cn } from "@raceiq/frontend-pure/class-names";
import type { SetupEditorAdapter } from "./setup-editor-adapter";
import { type SetupCell, steppedValue, withoutUnit } from "./setup-editor-rows";

export const SETUP_CARD = "min-w-0 rounded-app-card bg-app-card px-4 py-5 @xl/editor:px-[22px]";
const CARD_HEADING = "text-app-heading font-semibold";
const NOTE = "text-app-detail text-app-text-muted";
const NUDGE = "h-[34px] flex-1 !rounded-full bg-app-card-raised text-app-text hover:bg-app-selected";

export interface SetupChange { cell: SetupCell; from: number; to: number }

function ChangeRow({ change, formatValue, onRestore }: { change: SetupChange; formatValue: SetupEditorAdapter["formatValue"]; onRestore: (change: SetupChange) => void }) {
  const { cell, from, to } = change;
  return (
    <li>
      <button type="button" className="flex w-full cursor-pointer flex-wrap items-center gap-x-3 rounded-lg px-2 py-[7px] text-left hover:bg-app-card-raised focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent" title={m.setup_editor_restore({ setting: cell.name, value: formatValue(cell.source, from) })} onClick={() => onRestore(change)}>
        <span className="grow text-app-text-secondary">{cell.name}</span>
        <span className="flex items-center gap-1.5 tabular-nums text-app-text-muted">{withoutUnit(cell.source, formatValue(cell.source, from))}<MoveRight aria-hidden="true" className="size-4 shrink-0" /><span className="font-semibold text-app-accent">{formatValue(cell.source, to)}</span></span>
      </button>
    </li>
  );
}

function changeStatus(count: number, unsaved: boolean, fromFile: boolean): string {
  if (count === 0 && !unsaved) return fromFile ? m.setup_editor_unchanged() : "";
  const state = unsaved ? m.setup_editor_not_saved() : m.setup_editor_edited();
  return count === 0 ? state : `${count} \u00b7 ${state}`;
}

/** What was changed so far, and buttons that nudge the selected setting. */
export function SetupChanges({ changes, selected, selectedValue, unsaved, fromFile, formatValue, onRestore, onStep }: {
  changes: readonly SetupChange[];
  selected: SetupCell | undefined;
  selectedValue: unknown;
  unsaved: boolean;
  /** Changes are counted from the setup file the player started with. */
  fromFile: boolean;
  formatValue: SetupEditorAdapter["formatValue"];
  onRestore: (change: SetupChange) => void;
  onStep: (cell: SetupCell, direction: 1 | -1) => void;
}) {
  return (
    <section aria-label={m.setup_editor_changes()} className={cn(SETUP_CARD, "flex min-h-0 flex-col")}>
      <div className="flex shrink-0 items-baseline justify-between gap-3">
        <h2 className={CARD_HEADING}>{m.setup_editor_changes()}</h2>
        <span className={NOTE}>{changeStatus(changes.length, unsaved, fromFile)}</span>
      </div>
      {changes.length === 0
        ? <p className={`mt-2 ${NOTE}`}>{m.setup_editor_hint()}</p>
        : <ul className="mt-2 min-h-0 overflow-y-auto -mx-2 [scrollbar-width:thin]">{changes.map((change) => <ChangeRow key={change.cell.knob} change={change} formatValue={formatValue} onRestore={onRestore} />)}</ul>}
      {selected && (
        <div className="mt-3 shrink-0">
          <p className={NOTE}>{selected.name}</p>
          <div className="mt-2 flex gap-2">
            <Button variant="app-ghost" className={NUDGE} disabled={steppedValue(selected.source, selectedValue, -1) === undefined} onClick={() => onStep(selected, -1)}>{m.setup_editor_less()}</Button>
            <Button variant="app-ghost" className={NUDGE} disabled={steppedValue(selected.source, selectedValue, 1) === undefined} onClick={() => onStep(selected, 1)}>{m.setup_editor_more()}</Button>
          </div>
        </div>
      )}
    </section>
  );
}

export function LapTimeCard() {
  return (
    <section aria-label={m.setup_editor_lap_time()} className={cn(SETUP_CARD, "shrink-0")}>
      <h2 className={CARD_HEADING}>{m.setup_editor_lap_time()}</h2>
      <p className={`mt-2 ${NOTE}`}>{m.setup_editor_lap_time_none()}</p>
    </section>
  );
}
