import { type ComponentProps, type ComponentType, type ReactNode, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { SetupContentSection } from "@raceiq/shared/racing/setups/content";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { DropdownMenu } from "@raceiq/client-ui/DropdownMenu";
import { cn } from "@raceiq/frontend-pure/class-names";
import { LapTimeCard, SETUP_CARD, type SetupChange, SetupChanges } from "./SetupChanges";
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

/** Setup editor with the car in the middle: pointing at a setting lights up the part it changes. Fills its container. */
export function SetupEditor({ adapter, sections, settings, originalKnobs, carId, stage: Stage, onChange, savedSettings, details, otherSetups = [], notice, ...header }: SetupEditorFrame & {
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
  const [detailsOpen, setDetailsOpen] = useState(!header.name);

  const editable = useMemo(() => [
    ...cells,
    ...rows.more.map(({ section, row }): SetupCell => ({ knob: row.knob!, name: `${section} ${row.label}`, help: "", parts: [], source: row, column: "full" })),
  ], [cells, rows]);
  const changes = changedCells(editable, originalKnobs, settings);
  const changedKnobs = new Set(changes.map(({ cell }) => cell.knob));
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
  const focusKnob = (knob: string) => {
    setSelectedKnob(knob);
    setHoveredKnob(null);
  };

  return (
    <div className="@container/editor flex h-full min-h-0 flex-col gap-[14px] bg-app-bg text-app-subtext text-app-text [color-scheme:dark]" data-testid="setup-editor">
      <EditorHeader {...header} otherSetups={otherSetups} unsaved={unsaved} onOpenDetails={() => setDetailsOpen(true)} />
      {notice && <div className="shrink-0 px-4 @xl/editor:px-7">{notice}</div>}

      <div className="flex min-h-0 flex-1 flex-col gap-[14px] overflow-y-auto px-4 pb-[14px] @xl/editor:px-7 @min-[1180px]/editor:grid @min-[1180px]/editor:grid-cols-[390px_minmax(0,1fr)_290px] @min-[1180px]/editor:grid-rows-[minmax(0,1fr)] @min-[1180px]/editor:overflow-hidden">
        <SetupSettingList rows={rows} settings={settings} formatValue={adapter.formatValue} formatNarrowValue={adapter.formatNarrowValue} activeKnob={active?.knob} selectedKnob={selected?.knob} changedKnobs={changedKnobs} onSelect={focusKnob} onHover={setHoveredKnob} onStep={step} onChange={onChange} />

        <CarColumn stage={Stage} adapter={adapter} carId={carId} active={active} settings={settings} />

        <aside className="flex shrink-0 flex-col gap-[14px] @min-[1180px]/editor:min-h-0 @min-[1180px]/editor:justify-end">
          <SetupChanges changes={changes} selected={selected} selectedValue={selected && settings[selected.knob]} formatValue={adapter.formatValue} unsaved={unsaved} fromFile={originalKnobs !== undefined} onRestore={restore} onStep={step} />
          <LapTimeCard />
        </aside>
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

export function SetupEditorButton({ main, ...props }: Omit<ComponentProps<typeof Button>, "className" | "variant"> & { main?: boolean }) {
  const look = main ? "bg-app-accent font-semibold text-app-on-filled hover:bg-app-accent-hover hover:text-app-on-filled" : "bg-app-card text-app-text hover:bg-app-card-raised";
  return <Button variant="app-ghost" className={`h-[38px] !rounded-full px-[18px] ${look}`} {...props} />;
}

/** The setup's name, opening the car's other setups when there are any. */
function SetupTitle({ name, otherSetups, unsaved, onOpenSetup }: { name: string; otherSetups: readonly { id: string; name: string }[]; unsaved: boolean; onOpenSetup?: (id: string) => void }) {
  const title = name || m.setup_editor_untitled();
  return (
    <h1 className="flex min-w-0 text-app-visualization-value font-semibold">
      {otherSetups.length === 0 ? <span className="truncate" title={title}>{title}</span> : (
        <DropdownMenu
          align="left"
          trigger={<button type="button" title={title} className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded focus-visible:outline-2 focus-visible:outline-app-accent"><span className="truncate">{title}</span><ChevronDown aria-label={m.setup_editor_other_setups()} className="size-4 shrink-0 text-app-text-muted" /></button>}
          items={otherSetups.map((setup) => ({ key: setup.id, label: setup.name, disabled: unsaved, title: unsaved ? m.setup_editor_save_first() : undefined, onClick: () => onOpenSetup?.(setup.id) }))}
        />
      )}
    </h1>
  );
}

function EditorHeader({ name, otherSetups, unsaved, detailsUnsaved, canSave, saving, onOpenSetup, onOpenDetails, onCancel, actions }: Pick<SetupEditorFrame, "name" | "detailsUnsaved" | "canSave" | "saving" | "onOpenSetup" | "onCancel" | "actions"> & {
  otherSetups: readonly { id: string; name: string }[];
  unsaved: boolean;
  onOpenDetails: () => void;
}) {
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-[10px] px-4 pt-4 @xl/editor:px-7 @xl/editor:pt-6">
      <div className="flex min-w-0 flex-1 basis-60 items-center gap-[10px]">
        <SetupEditorButton aria-label={m.common_cancel()} onClick={onCancel}>&larr;</SetupEditorButton>
        <SetupTitle name={name} otherSetups={otherSetups} unsaved={unsaved || detailsUnsaved} onOpenSetup={onOpenSetup} />
      </div>
      <div className="flex flex-wrap items-center gap-[10px]">
        {actions}
        <SetupEditorButton onClick={onOpenDetails}>{m.setup_editor_settings()}</SetupEditorButton>
        <SetupEditorButton type="submit" main disabled={!canSave}>{saving ? m.common_saving() : m.common_save()}</SetupEditorButton>
      </div>
    </header>
  );
}

/** The car with the active setting's part lit up, above that setting's explanation. */
function CarColumn({ stage: Stage, adapter, carId, active, settings }: { stage: ComponentType<SetupStageProps>; adapter: SetupEditorAdapter; carId: string | null; active: SetupCell | undefined; settings: Record<string, unknown> }) {
  const [partCanvas, setPartCanvas] = useState<HTMLCanvasElement | null>(null);
  return (
    <div className="flex min-w-0 shrink-0 flex-col gap-[14px] @min-[1180px]/editor:min-h-0">
      <div className="h-72 shrink-0 @min-[1180px]/editor:h-auto @min-[1180px]/editor:min-h-0 @min-[1180px]/editor:flex-1 @min-[1180px]/editor:shrink"><Stage carId={carId} carSource={adapter.carSource} parts={active?.parts ?? []} partCanvas={partCanvas} /></div>
      {active && <SettingDetail cell={active} value={adapter.formatValue(active.source, settings[active.knob])} canvasRef={setPartCanvas} />}
    </div>
  );
}

const MAX_LARGE_VALUE_LENGTH = 8;

function SettingDetail({ cell, value, canvasRef }: { cell: SetupCell; value: string; canvasRef: (canvas: HTMLCanvasElement | null) => void }) {
  const large = /\d/.test(value) && value.length <= MAX_LARGE_VALUE_LENGTH;
  return (
    <section aria-label={cell.name} className={cn(SETUP_CARD, "@container/part shrink-0")} data-testid="setup-detail">
      <div className="grid items-center gap-5 @min-[340px]/part:min-h-36 @min-[340px]/part:grid-cols-[170px_minmax(0,1fr)]">
        <canvas ref={canvasRef} width={660} height={480} aria-hidden="true" className="hidden h-[124px] w-full object-contain @min-[340px]/part:block" />
        <div className="min-w-0">
          <h2 className="text-app-heading font-semibold">{cell.name}</h2>
          <p className={`my-2.5 leading-tight font-semibold ${large ? "text-app-instrument-value" : "text-app-visualization-emphasis"}`}><DotNumber value={value} /></p>
          <p className="leading-normal text-app-text-secondary">{cell.help}</p>
        </div>
      </div>
    </section>
  );
}
