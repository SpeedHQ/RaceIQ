import { type ComponentType, type ReactNode, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { SetupContentSection } from "@raceiq/shared/racing/setups/content";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { DropdownMenu } from "@raceiq/client-ui/DropdownMenu";
import { cn } from "@raceiq/frontend-pure/class-names";
import { SETUP_PANEL, type SetupChange, SetupChanges } from "./SetupChanges";
import { SetupSettingList } from "./SetupSettingList";
import type { SetupEditorAdapter } from "./setup-editor-adapter";
import { setupEditorRows, type SetupCell, steppedValue } from "./setup-editor-rows";
import type { SetupStageProps } from "./setup-parts";

export interface SetupEditorFrame {
  name: string;
  /** Settings as last saved; absent for a setup that has never been saved. */
  savedSettings?: Record<string, unknown>;
  /** Name, car, track or another detail differs from the saved setup. */
  detailsUnsaved: boolean;
  canSave: boolean;
  saving: boolean;
  /** Name, car, track and the other descriptive fields; opened from Settings. */
  details: ReactNode;
  /** Other setups for the same car, reachable from the title. */
  otherSetups?: readonly { id: string; name: string }[];
  onOpenSetup?: (id: string) => void;
  onCancel: () => void;
  /** Extra buttons in the header. */
  actions?: ReactNode;
  /** Message under the header. */
  notice?: ReactNode;
}

function changedCells(cells: readonly SetupCell[], originalKnobs: Record<string, number> | undefined, settings: Record<string, unknown>): SetupChange[] {
  return cells.flatMap((cell) => {
    const from = originalKnobs?.[cell.knob];
    const to = settings[cell.knob];
    return from !== undefined && typeof to === "number" && from !== to ? [{ cell, from, to }] : [];
  });
}

/** The setting last picked, and the one whose part is lit up: the hovered one, else the picked one. */
function useKnobFocus(cells: readonly SetupCell[], initialKnob: string | undefined) {
  const [selectedKnob, setSelectedKnob] = useState(initialKnob);
  const [hoveredKnob, setHoveredKnob] = useState<string | null>(null);
  const selected = cells.find((cell) => cell.knob === selectedKnob) ?? cells[0];
  const active = cells.find((cell) => cell.knob === hoveredKnob) ?? selected;
  return { selected, active, setSelectedKnob, setHoveredKnob };
}

function editStatus(changeCount: number, originalKnobs: Record<string, number> | undefined) {
  if (changeCount > 0) return m.setup_editor_edited();
  return originalKnobs && m.setup_editor_unchanged();
}

/** Setup editor with the car in the middle: pointing at a setting lights up the part it changes. Fills its container. */
export function SetupEditor({ adapter, sections, settings, originalKnobs, carId, stage: Stage, onChange, name, savedSettings, detailsUnsaved, canSave, saving, details, otherSetups = [], onOpenSetup, onCancel, actions, notice }: SetupEditorFrame & {
  adapter: SetupEditorAdapter;
  sections: readonly SetupContentSection[];
  settings: Record<string, unknown>;
  originalKnobs?: Record<string, number>;
  carId: string | null;
  stage: ComponentType<SetupStageProps>;
  onChange: (knob: string, value: number | undefined) => void;
}) {
  const rows = useMemo(() => setupEditorRows(sections, adapter.groups), [sections, adapter.groups]);
  const cells = useMemo(() => rows.groups.flatMap((group) => group.rows.flatMap((row) => row.cells)), [rows]);
  const { selected, active, setSelectedKnob, setHoveredKnob } = useKnobFocus(cells, adapter.initialKnob);
  const [detailsOpen, setDetailsOpen] = useState(!name);

  const editable = useMemo(() => [
    ...cells,
    ...rows.more.map(({ section, row }): SetupCell => ({ knob: row.knob!, name: `${section} ${row.label}`, help: "", parts: [], source: row, column: "full" })),
  ], [cells, rows]);
  const changes = changedCells(editable, originalKnobs, settings);
  const unsaved = editable.some((cell) => settings[cell.knob] !== savedSettings?.[cell.knob]);
  const step = (cell: SetupCell, direction: 1 | -1) => {
    setSelectedKnob(cell.knob);
    const next = steppedValue(cell.source, settings[cell.knob], direction);
    if (next !== undefined) onChange(cell.knob, next);
  };
  const restore = ({ cell, from }: SetupChange) => {
    if (cells.includes(cell)) setSelectedKnob(cell.knob);
    onChange(cell.knob, from);
  };

  return (
    <div className="@container/editor flex h-full min-h-0 flex-col bg-app-bg font-setup-editor text-app-text" data-testid="setup-editor">
      <EditorHeader name={name} otherSetups={otherSetups} unsaved={unsaved} detailsUnsaved={detailsUnsaved} canSave={canSave} saving={saving} status={editStatus(changes.length, originalKnobs)} onOpenSetup={onOpenSetup} onOpenDetails={() => setDetailsOpen(true)} onCancel={onCancel} actions={actions} />
      {notice}

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto @5xl/editor:grid @5xl/editor:grid-cols-[24rem_minmax(0,1fr)_19rem] @5xl/editor:overflow-hidden">
        <SetupSettingList rows={rows} settings={settings} formatValue={adapter.formatValue} formatNarrowValue={adapter.formatNarrowValue} activeKnob={active?.knob} selectedKnob={selected?.knob} onSelect={setSelectedKnob} onHover={setHoveredKnob} onStep={step} onChange={onChange} />

        <CarColumn stage={Stage} adapter={adapter} carId={carId} active={active} settings={settings} />

        <SetupChanges changes={changes} selected={selected} selectedValue={selected && settings[selected.knob]} formatValue={adapter.formatValue} unsaved={unsaved} onRestore={restore} onStep={step} />
      </div>

      <Dialog open={detailsOpen} onOpenChange={setDetailsOpen}>
        <DialogContent size="lg">
          <DialogHeader><DialogTitle>{m.setup_editor_settings()}</DialogTitle></DialogHeader>
          {details}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The setup's name, opening the car's other setups. */
function SetupTitle({ name, otherSetups, unsaved, onOpenSetup }: { name: string; otherSetups: readonly { id: string; name: string }[]; unsaved: boolean; onOpenSetup?: (id: string) => void }) {
  return (
    <DropdownMenu
      align="left"
      trigger={<button type="button" disabled={otherSetups.length === 0} className="flex min-w-0 items-center gap-1.5 text-base font-semibold text-app-text"><span className="truncate">{name || m.setup_editor_untitled()}</span>{otherSetups.length > 0 && <ChevronDown aria-label={m.setup_editor_other_setups()} className="size-4 shrink-0 text-app-text-muted" />}</button>}
      items={otherSetups.map((setup) => ({ key: setup.id, label: setup.name, disabled: unsaved, title: unsaved ? m.setup_editor_save_first() : undefined, onClick: () => onOpenSetup?.(setup.id) }))}
    />
  );
}

function EditorHeader({ name, otherSetups, unsaved, detailsUnsaved, canSave, saving, status, onOpenSetup, onOpenDetails, onCancel, actions }: Pick<SetupEditorFrame, "name" | "detailsUnsaved" | "canSave" | "saving" | "onOpenSetup" | "onCancel" | "actions"> & {
  otherSetups: readonly { id: string; name: string }[];
  unsaved: boolean;
  status: ReactNode;
  onOpenDetails: () => void;
}) {
  return (
    <header className="flex min-h-12 shrink-0 items-center gap-x-3 border-b border-app-border bg-app-bg px-3 font-sans">
      <Button type="button" variant="app-ghost" size="app-sm" aria-label={m.common_cancel()} onClick={onCancel}>&larr;</Button>
      <SetupTitle name={name} otherSetups={otherSetups} unsaved={unsaved || detailsUnsaved} onOpenSetup={onOpenSetup} />
      <div className="flex shrink-0 items-center gap-2">
        {actions}
        <Button type="button" variant="app-outline" size="app-sm" onClick={onOpenDetails}>{m.setup_editor_settings()}</Button>
        <Button type="submit" variant="app-primary" size="app-sm" disabled={!canSave}>{saving ? m.common_saving() : m.common_save()}</Button>
      </div>
      <span className="hidden shrink-0 text-app-label text-app-text-muted @2xl/editor:block">{status}</span>
    </header>
  );
}

/** The car with the active setting's part lit up, above that setting's explanation. */
function CarColumn({ stage: Stage, adapter, carId, active, settings }: { stage: ComponentType<SetupStageProps>; adapter: SetupEditorAdapter; carId: string | null; active: SetupCell | undefined; settings: Record<string, unknown> }) {
  const [partCanvas, setPartCanvas] = useState<HTMLCanvasElement | null>(null);
  return (
    <section className="order-1 flex min-w-0 shrink-0 flex-col @5xl/editor:order-2 @5xl/editor:min-h-0 @5xl/editor:pb-6">
      <div className="h-72 shrink-0 @5xl/editor:h-auto @5xl/editor:min-h-0 @5xl/editor:flex-1 @5xl/editor:shrink"><Stage carId={carId} carSource={adapter.carSource} parts={active?.parts ?? []} partCanvas={partCanvas} /></div>
      {active && <SettingDetail cell={active} value={adapter.formatValue(active.source, settings[active.knob])} canvasRef={setPartCanvas} />}
    </section>
  );
}

function SettingDetail({ cell, value, canvasRef }: { cell: SetupCell; value: string; canvasRef: (canvas: HTMLCanvasElement | null) => void }) {
  return (
    <div className={cn(SETUP_PANEL, "mx-4 grid shrink-0 grid-cols-1 rounded @xl/editor:grid-cols-2 @5xl/editor:mx-0 @5xl/editor:h-60 @5xl/editor:grid-cols-[1.1fr_1fr_1fr]")} data-testid="setup-detail">
      <canvas ref={canvasRef} width={660} height={480} aria-hidden="true" className="hidden h-full min-h-0 w-full object-contain @5xl/editor:block" />
      <div className="border-app-border p-4 @5xl/editor:overflow-y-auto @5xl/editor:border-l">
        <h2 className="flex justify-between gap-3 text-app-body"><span>{cell.name}</span><span className="shrink-0 tabular-nums">{value}</span></h2>
        <p className="mt-3 text-app-detail leading-relaxed text-app-text-secondary">{cell.help}</p>
      </div>
      <div className="flex flex-col border-t border-app-border p-4 @xl/editor:border-t-0 @xl/editor:border-l">
        <h2 className="text-app-body">{m.setup_editor_lap_time()}</h2>
        <p className="mt-3 text-app-detail leading-relaxed text-app-text-secondary @5xl/editor:mt-auto">{m.setup_editor_lap_time_none()}</p>
      </div>
    </div>
  );
}
