import { type ComponentType, type ReactNode, useMemo, useState } from "react";
import { ChevronDown, MoveRight } from "lucide-react";
import type { SetupContentRow, SetupContentSection } from "@raceiq/shared/racing/setups/content";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { DropdownMenu } from "@raceiq/client-ui/DropdownMenu";
import { cn } from "@raceiq/frontend-pure/class-names";
import { displayValue, displayWithUnit, setupEditorRows, type SetupCell, steppedValue } from "./setup-editor-rows";
import type { SetupStageProps } from "./setup-parts";

export interface SetupEditorFrame {
  name: string;
  /** Settings as last saved; absent for a setup that has never been saved. */
  savedSettings?: Record<string, unknown>;
  canSave: boolean;
  saving: boolean;
  /** Name, car, track and the other descriptive fields; opened from Settings. */
  details: ReactNode;
  /** Other setups for the same car, reachable from the title. */
  otherSetups?: readonly { id: string; name: string }[];
  onOpenSetup?: (id: string) => void;
  onCancel: () => void;
}

const PANEL = "border border-app-border";

/** Setup editor with the car in the middle: pointing at a setting lights up the part it changes. Fills its container. */
export function SetupEditor({ sections, settings, originalKnobs, carId, stage: Stage, onChange, name, savedSettings, canSave, saving, details, otherSetups = [], onOpenSetup, onCancel }: SetupEditorFrame & {
  sections: readonly SetupContentSection[];
  settings: Record<string, unknown>;
  originalKnobs?: Record<string, number>;
  carId: string | null;
  stage: ComponentType<SetupStageProps>;
  onChange: (knob: string, value: number | undefined) => void;
}) {
  const { groups, more, fixed } = useMemo(() => setupEditorRows(sections), [sections]);
  const cells = useMemo(() => groups.flatMap((group) => group.rows.flatMap((row) => row.cells)), [groups]);
  const [selectedKnob, setSelectedKnob] = useState("rearWing");
  const [hoveredKnob, setHoveredKnob] = useState<string | null>(null);
  const [partCanvas, setPartCanvas] = useState<HTMLCanvasElement | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(!name);

  const selected = cells.find((cell) => cell.knob === selectedKnob) ?? cells[0];
  const active = cells.find((cell) => cell.knob === hoveredKnob) ?? selected;
  const changes = cells.flatMap((cell) => {
    const from = originalKnobs?.[cell.knob];
    const to = settings[cell.knob];
    return from !== undefined && typeof to === "number" && from !== to ? [{ cell, from, to }] : [];
  });
  const unsaved = cells.some((cell) => settings[cell.knob] !== savedSettings?.[cell.knob]);
  const step = (cell: SetupCell, direction: 1 | -1) => {
    setSelectedKnob(cell.knob);
    const next = steppedValue(cell.source, settings[cell.knob], direction);
    if (next !== undefined) onChange(cell.knob, next);
  };

  return (
    <div className="@container/editor flex h-full min-h-0 flex-col bg-app-bg font-setup-editor text-app-text" data-testid="setup-editor">
      <header className="flex min-h-12 shrink-0 items-center gap-x-3 border-b border-app-border bg-app-bg px-3 font-sans">
        <Button type="button" variant="app-ghost" size="app-sm" aria-label={m.common_cancel()} onClick={onCancel}>&larr;</Button>
        <DropdownMenu
          align="left"
          trigger={<button type="button" disabled={otherSetups.length === 0} className="flex min-w-0 items-center gap-1.5 text-base font-semibold text-app-text"><span className="truncate">{name || m.setup_editor_untitled()}</span>{otherSetups.length > 0 && <ChevronDown aria-label={m.setup_editor_other_setups()} className="size-4 shrink-0 text-app-text-muted" />}</button>}
          items={otherSetups.map((setup) => ({ key: setup.id, label: setup.name, disabled: unsaved, title: unsaved ? m.setup_editor_save_first() : undefined, onClick: () => onOpenSetup?.(setup.id) }))}
        />
        <div className="flex shrink-0 items-center gap-2">
          <Button type="button" variant="app-outline" size="app-sm" onClick={() => setDetailsOpen(true)}>{m.setup_editor_settings()}</Button>
          <Button type="submit" variant="app-primary" size="app-sm" disabled={!canSave}>{saving ? m.common_saving() : m.common_save()}</Button>
        </div>
        <span className="hidden shrink-0 text-app-label text-app-text-muted @2xl/editor:block">{changes.length > 0 ? m.setup_editor_edited() : originalKnobs && m.setup_editor_unchanged()}</span>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto @5xl/editor:grid @5xl/editor:grid-cols-[24rem_minmax(0,1fr)_19rem] @5xl/editor:overflow-hidden">
        <section className="order-2 flex shrink-0 flex-col px-4 pt-4 @5xl/editor:order-1 @5xl/editor:min-h-0" onPointerLeave={() => setHoveredKnob(null)}>
          <div className="min-h-0 pb-6 @5xl/editor:flex-1 @5xl/editor:overflow-y-auto">
            {groups.map((group) => (
              <section key={group.title} aria-label={group.title} className="mb-2">
                <SettingGrid className="mb-1 border-b border-app-border pb-1.5">
                  <h2 className={cn("text-app-body", !group.paired && "col-span-3")}>{group.title}</h2>
                  {group.paired && <><span className="text-center text-app-label text-app-text-muted">{m.setup_editor_front()}</span><span className="text-center text-app-label text-app-text-muted">{m.setup_editor_rear()}</span></>}
                </SettingGrid>
                {group.rows.map((row) => (
                  <SettingGrid key={row.label} className={cn("min-h-7 text-app-detail", row.cells.some((cell) => cell.knob === active?.knob) ? "text-app-text" : "text-app-text-secondary")}>
                    <span className="truncate" title={row.label} onPointerEnter={() => setHoveredKnob(row.cells[0]!.knob)}>{row.label}</span>
                    {row.cells.map((cell) => (
                      <Stepper key={cell.knob} name={cell.name} row={cell.source} value={settings[cell.knob]} wide={cell.column === "full"} selected={cell.knob === selected?.knob} onFocus={() => setSelectedKnob(cell.knob)} onHover={() => setHoveredKnob(cell.knob)} onStep={(direction) => step(cell, direction)} onChange={(value) => onChange(cell.knob, value)} />
                    ))}
                  </SettingGrid>
                ))}
              </section>
            ))}
            {more.length > 0 && (
              <Extra title={m.setup_editor_more_settings()}>
                {more.map(({ section, row }) => {
                  const label = `${section} ${row.label}`;
                  return (
                    <SettingGrid key={row.knob} className="min-h-7 text-app-detail text-app-text-secondary">
                      <span className="truncate" title={label}>{row.label}</span>
                      <Stepper name={label} row={row} value={settings[row.knob!]} wide selected={false} onStep={(direction) => {
                        const next = steppedValue(row, settings[row.knob!], direction);
                        if (next !== undefined) onChange(row.knob!, next);
                      }} onChange={(value) => onChange(row.knob!, value)} />
                    </SettingGrid>
                  );
                })}
              </Extra>
            )}
            {fixed.length > 0 && (
              <Extra title={m.setup_editor_fixed_settings()}>
                {fixed.map(({ section, row }, index) => (
                  <SettingGrid key={`${section} ${row.label} ${index}`} className="min-h-7 text-app-detail text-app-text-muted">
                    <span className="truncate" title={`${section} ${row.label}`}>{row.label}</span>
                    <span className="col-span-2 truncate text-center" title={row.value}>{row.value}</span>
                  </SettingGrid>
                ))}
              </Extra>
            )}
          </div>
        </section>

        <section className="order-1 flex min-w-0 shrink-0 flex-col @5xl/editor:order-2 @5xl/editor:min-h-0 @5xl/editor:pb-6">
          <div className="h-72 shrink-0 @5xl/editor:h-auto @5xl/editor:min-h-0 @5xl/editor:flex-1 @5xl/editor:shrink"><Stage carId={carId} parts={active?.parts ?? []} partCanvas={partCanvas} /></div>
          {active && (
            <div className={cn(PANEL, "mx-4 grid shrink-0 grid-cols-1 rounded @xl/editor:grid-cols-2 @5xl/editor:mx-0 @5xl/editor:h-60 @5xl/editor:grid-cols-[1.1fr_1fr_1fr]")} data-testid="setup-detail">
              <canvas ref={setPartCanvas} width={660} height={480} aria-hidden="true" className="hidden h-full min-h-0 w-full object-contain @5xl/editor:block" />
              <div className="border-app-border p-4 @5xl/editor:overflow-y-auto @5xl/editor:border-l">
                <h2 className="flex justify-between gap-3 text-app-body"><span>{active.name}</span><span className="shrink-0 tabular-nums">{displayWithUnit(active.source, settings[active.knob])}</span></h2>
                <p className="mt-3 text-app-detail leading-relaxed text-app-text-secondary">{active.help}</p>
              </div>
              <div className="flex flex-col border-t border-app-border p-4 @xl/editor:border-t-0 @xl/editor:border-l">
                <h2 className="text-app-body">{m.setup_editor_lap_time()}</h2>
                <p className="mt-3 text-app-detail leading-relaxed text-app-text-secondary @5xl/editor:mt-auto">{m.setup_editor_lap_time_none()}</p>
              </div>
            </div>
          )}
        </section>

        <aside className="order-3 flex shrink-0 flex-col justify-end p-4 @5xl/editor:min-h-0 @5xl/editor:pb-6 @5xl/editor:pl-6">
          {changes.length === 0 && <p className="mb-4 border-l-2 border-app-text pl-3 text-app-body leading-relaxed">{m.setup_editor_hint()}</p>}
          {changes.length > 0 && (
            <section aria-label={m.setup_editor_changes()} className={cn(PANEL, "mb-4 flex min-h-0 flex-col rounded")}>
              <ul className="min-h-0 overflow-y-auto">
                {changes.map(({ cell, from, to }) => (
                  <li key={cell.knob}>
                    <button type="button" className="flex min-h-10 w-full items-center gap-3 border-b border-app-border px-3 text-left text-app-detail hover:bg-app-surface" title={m.setup_editor_restore({ setting: cell.name, value: displayWithUnit(cell.source, from) })} onClick={() => { setSelectedKnob(cell.knob); onChange(cell.knob, from); }}>
                      <span className="min-w-0 flex-1">{cell.name}</span>
                      <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-app-text-muted">{displayValue(cell.source, from)}<MoveRight aria-hidden="true" className="size-4" /><span className="text-app-text">{displayWithUnit(cell.source, to)}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
              <p className="flex min-h-13 shrink-0 items-center justify-between px-3"><span className="text-app-title text-status-success tabular-nums">{changes.length}</span>{unsaved && <span className="text-app-detail text-app-text-muted">{m.setup_editor_not_saved()}</span>}</p>
            </section>
          )}
          {selected && (
            <div className={cn(PANEL, "rounded")}>
              <p className="border-b border-app-border px-4 py-2 text-app-detail">{selected.name}</p>
              <div className="flex gap-2 p-3">
                <Button type="button" variant="app-outline" size="app-md" onClick={() => step(selected, -1)}>{m.setup_editor_less()}</Button>
                <Button type="button" variant="app-outline" size="app-md" onClick={() => step(selected, 1)}>{m.setup_editor_more()}</Button>
              </div>
            </div>
          )}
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

function SettingGrid({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("grid grid-cols-[minmax(0,1fr)_5.5rem_5.5rem] items-center gap-1", className)}>{children}</div>;
}

function Extra({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="mb-2">
      <summary className="mb-1 cursor-pointer border-b border-app-border pb-1.5 text-app-body text-app-text-secondary hover:text-app-text">{title}</summary>
      {children}
    </details>
  );
}

function Stepper({ name, row, value, wide, selected, onFocus, onHover, onStep, onChange }: {
  name: string;
  row: SetupContentRow;
  value: unknown;
  wide: boolean;
  selected: boolean;
  onFocus?: () => void;
  onHover?: () => void;
  onStep: (direction: 1 | -1) => void;
  onChange: (value: number | undefined) => void;
}) {
  const button = cn("h-full shrink-0", wide ? "w-7" : "w-5", "text-app-text-secondary hover:text-app-text disabled:text-app-text-dim disabled:opacity-40");
  return (
    <div className={cn("flex h-6.5 items-center rounded-xs border bg-app-surface text-app-text", wide && "col-span-2", selected ? "border-app-text" : "border-transparent hover:bg-app-surface-hover")} onPointerEnter={onHover}>
      <button type="button" className={button} aria-label={m.setup_editor_decrease({ setting: name })} disabled={steppedValue(row, value, -1) === undefined} onClick={() => onStep(-1)}>&minus;</button>
      <input
        aria-label={name}
        type="number"
        step="any"
        className="w-0 min-w-0 flex-1 [appearance:textfield] bg-transparent text-center tabular-nums outline-none [&::-webkit-inner-spin-button]:appearance-none"
        value={displayValue(row, value)}
        placeholder="&mdash;"
        onFocus={onFocus}
        onChange={(event) => onChange(Number.isFinite(event.currentTarget.valueAsNumber) ? event.currentTarget.valueAsNumber / (row.scale ?? 1) : undefined)}
      />
      <button type="button" className={button} aria-label={m.setup_editor_increase({ setting: name })} disabled={steppedValue(row, value, 1) === undefined} onClick={() => onStep(1)}>+</button>
    </div>
  );
}
