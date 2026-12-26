import { MoveRight } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { cn } from "@raceiq/frontend-pure/class-names";
import { displayValue, displayWithUnit, type SetupCell } from "./setup-editor-rows";

export const SETUP_PANEL = "border border-app-border";

export interface SetupChange { cell: SetupCell; from: number; to: number }

function ChangeRow({ change, onRestore }: { change: SetupChange; onRestore: (change: SetupChange) => void }) {
  const { cell, from, to } = change;
  return (
    <li>
      <button type="button" className="flex min-h-10 w-full items-center gap-3 border-b border-app-border px-3 text-left text-app-detail hover:bg-app-surface" title={m.setup_editor_restore({ setting: cell.name, value: displayWithUnit(cell.source, from) })} onClick={() => onRestore(change)}>
        <span className="min-w-0 flex-1">{cell.name}</span>
        <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-app-text-muted">{displayValue(cell.source, from)}<MoveRight aria-hidden="true" className="size-4" /><span className="text-app-text">{displayWithUnit(cell.source, to)}</span></span>
      </button>
    </li>
  );
}

function ChangeList({ changes, unsaved, onRestore }: { changes: readonly SetupChange[]; unsaved: boolean; onRestore: (change: SetupChange) => void }) {
  return (
    <section aria-label={m.setup_editor_changes()} className={cn(SETUP_PANEL, "mb-4 flex min-h-0 flex-col rounded")}>
      <ul className="min-h-0 overflow-y-auto">
        {changes.map((change) => (
          <ChangeRow key={change.cell.knob} change={change} onRestore={onRestore} />
        ))}
      </ul>
      <p className="flex min-h-13 shrink-0 items-center justify-between px-3"><span className="text-app-title text-status-success tabular-nums">{changes.length}</span>{unsaved && <span className="text-app-detail text-app-text-muted">{m.setup_editor_not_saved()}</span>}</p>
    </section>
  );
}

/** What was changed so far, and buttons that nudge the selected setting. */
export function SetupChanges({ changes, selected, unsaved, onRestore, onStep }: {
  changes: readonly SetupChange[];
  selected: SetupCell | undefined;
  unsaved: boolean;
  onRestore: (change: SetupChange) => void;
  onStep: (cell: SetupCell, direction: 1 | -1) => void;
}) {
  return (
    <aside className="order-3 flex shrink-0 flex-col justify-end p-4 @5xl/editor:min-h-0 @5xl/editor:pb-6 @5xl/editor:pl-6">
      {changes.length === 0 && <p className="mb-4 border-l-2 border-app-text pl-3 text-app-body leading-relaxed">{m.setup_editor_hint()}</p>}
      {changes.length > 0 && <ChangeList changes={changes} unsaved={unsaved} onRestore={onRestore} />}
      {selected && (
        <div className={cn(SETUP_PANEL, "rounded")}>
          <p className="border-b border-app-border px-4 py-2 text-app-detail">{selected.name}</p>
          <div className="flex gap-2 p-3">
            <Button type="button" variant="app-outline" size="app-md" onClick={() => onStep(selected, -1)}>{m.setup_editor_less()}</Button>
            <Button type="button" variant="app-outline" size="app-md" onClick={() => onStep(selected, 1)}>{m.setup_editor_more()}</Button>
          </div>
        </div>
      )}
    </aside>
  );
}
