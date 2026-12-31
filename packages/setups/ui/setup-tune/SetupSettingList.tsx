import { type ReactNode, useState } from "react";
import type { SetupContentRow } from "@raceiq/shared/racing/setups/content";
import { m } from "@raceiq/client-platform/messages";
import { cn } from "@raceiq/frontend-pure/class-names";
import { SETUP_CARD } from "./SetupChanges";
import type { SetupEditorAdapter } from "./setup-editor-adapter";
import { displayValue, type setupEditorRows, type SetupCell, steppedValue, withoutUnit } from "./setup-editor-rows";

type EditorRows = ReturnType<typeof setupEditorRows>;
type KnobChange = (knob: string, value: number | undefined) => void;

interface SettingRowsProps {
  settings: Record<string, unknown>;
  formatValue: SetupEditorAdapter["formatValue"];
  formatNarrowValue?: SetupEditorAdapter["formatNarrowValue"];
  /** Setting whose part is lit up. */
  activeKnob: string | undefined;
  selectedKnob: string | undefined;
  /** Settings that differ from the setup file. */
  changedKnobs: ReadonlySet<string>;
  onSelect: (knob: string) => void;
  onHover: (knob: string | null) => void;
  onStep: (cell: SetupCell, direction: 1 | -1) => void;
  onChange: KnobChange;
}

/** Every setting of the car, grouped, with the ones the car view cannot show folded away. */
export function SetupSettingList({ rows, ...rowProps }: SettingRowsProps & { rows: EditorRows }) {
  const { groups, more, fixed } = rows;
  const { settings, formatValue, changedKnobs, onHover, onChange } = rowProps;
  return (
    <section aria-label={m.setup_editor_settings()} className={cn(SETUP_CARD, "shrink-0 pb-0 @min-[1180px]/editor:min-h-0 @min-[1180px]/editor:overflow-y-auto [scrollbar-width:thin]")} onPointerLeave={() => onHover(null)}>
      <div className="gap-x-8 @3xl/editor:@max-[1180px]/editor:columns-2">
        {groups.map((group) => <SettingGroup key={group.title} group={group} {...rowProps} />)}
        {more.length > 0 && (
          <Extra title={m.setup_editor_more_settings()}>
            {more.map(({ section, row }) => <MoreSetting key={row.knob} section={section} row={row} value={settings[row.knob!]} formatValue={formatValue} changed={changedKnobs.has(row.knob!)} onChange={onChange} />)}
          </Extra>
        )}
        {fixed.length > 0 && (
          <Extra title={m.setup_editor_fixed_settings()}>
            {fixed.map(({ section, row }, index) => (
              <SettingGrid key={`${section} ${row.label} ${index}`} className="min-h-[34px] text-app-detail text-app-text-muted">
                <span className="line-clamp-2 break-words" title={`${section} ${row.label}`}>{row.label}</span>
                <span className="col-span-2 text-center break-words" title={row.value}>{row.value}</span>
              </SettingGrid>
            ))}
          </Extra>
        )}
      </div>
    </section>
  );
}

function SettingGroup({ group, ...rowProps }: SettingRowsProps & { group: EditorRows["groups"][number] }) {
  return (
    <section aria-label={group.title} className="break-inside-avoid pb-[18px]">
      <SettingGrid className="pb-1">
        <h2 className={cn("text-app-heading font-semibold", !group.paired && "col-span-3")}>{group.title}</h2>
        {group.paired && <><span className="text-center text-app-detail text-app-text-muted">{m.setup_editor_front()}</span><span className="text-center text-app-detail text-app-text-muted">{m.setup_editor_rear()}</span></>}
      </SettingGrid>
      {group.rows.map((row) => <SettingRow key={row.label} row={row} {...rowProps} />)}
    </section>
  );
}

function SettingRow({ row, settings, formatValue, formatNarrowValue, activeKnob, selectedKnob, changedKnobs, onSelect, onHover, onStep, onChange }: SettingRowsProps & { row: EditorRows["groups"][number]["rows"][number] }) {
  return (
    <SettingGrid className={row.cells.some((cell) => cell.knob === activeKnob) ? "font-semibold text-app-text" : "text-app-text-secondary"}>
      <span className="line-clamp-2 leading-tight break-words" title={row.label} onPointerEnter={() => onHover(row.cells[0]!.knob)}>{row.label}</span>
      {row.cells.map((cell) => (
        <Stepper key={cell.knob} name={cell.name} row={cell.source} value={settings[cell.knob]} formatValue={formatValue} formatNarrowValue={formatNarrowValue} wide={cell.column === "full"} selected={cell.knob === selectedKnob} changed={changedKnobs.has(cell.knob)} onFocus={() => onSelect(cell.knob)} onHover={() => onHover(cell.knob)} onStep={(direction) => onStep(cell, direction)} onChange={(value) => onChange(cell.knob, value)} />
      ))}
    </SettingGrid>
  );
}

/** A setting without a place on the car. */
function MoreSetting({ section, row, value, changed, formatValue, onChange }: { section: string; row: SetupContentRow; value: unknown; changed: boolean; formatValue: SetupEditorAdapter["formatValue"]; onChange: KnobChange }) {
  const label = `${section} ${row.label}`;
  const step = (direction: 1 | -1) => {
    const next = steppedValue(row, value, direction);
    if (next !== undefined) onChange(row.knob!, next);
  };
  return (
    <SettingGrid className="text-app-text-secondary">
      <span className="line-clamp-2 leading-tight break-words" title={label}>{row.label}</span>
      <Stepper name={label} row={row} value={value} formatValue={formatValue} wide selected={false} changed={changed} onStep={step} onChange={(next) => onChange(row.knob!, next)} />
    </SettingGrid>
  );
}

function SettingGrid({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("grid grid-cols-[minmax(0,1fr)_106px_106px] items-center gap-1.5 py-0.5", className)}>{children}</div>;
}

function Extra({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="pb-[18px]">
      <summary className="cursor-pointer pb-1 text-app-heading font-semibold text-app-text-secondary hover:text-app-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent">{title}</summary>
      {children}
    </details>
  );
}

function stepperText(row: SetupContentRow, value: unknown, format: SetupEditorAdapter["formatValue"]) {
  const number = displayValue(row, value);
  const text = number && withoutUnit(row, format(row, value));
  /** Text the number field cannot hold; shown over it until the field is edited. */
  const label = text === number ? undefined : text;
  return { number, label };
}

function StepperField({ name, scale, number, label, onChange }: ReturnType<typeof stepperText> & {
  name: string;
  scale: SetupContentRow["scale"];
  onChange: (value: number | undefined) => void;
}) {
  /** What is being typed, which can be empty or not yet a valid value; null outside typing. */
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="relative flex h-full min-w-0 flex-1 items-center">
      <input
        aria-label={name}
        aria-description={label}
        title={label}
        type="number"
        step="any"
        className={cn("peer w-full min-w-0 [appearance:textfield] bg-transparent text-center tabular-nums outline-none [&::-webkit-inner-spin-button]:appearance-none", label && "text-transparent focus:text-inherit")}
        value={draft ?? number}
        placeholder="&mdash;"
        onBlur={() => setDraft(null)}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          onChange(Number.isFinite(event.currentTarget.valueAsNumber) ? event.currentTarget.valueAsNumber / (scale ?? 1) : undefined);
        }}
      />
      {label && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 truncate text-center tabular-nums peer-focus:hidden">{label}</span>}
    </div>
  );
}

function Stepper({ name, row, value, formatValue, formatNarrowValue = formatValue, wide, selected, changed, onFocus, onHover, onStep, onChange }: {
  name: string;
  row: SetupContentRow;
  value: unknown;
  formatValue: SetupEditorAdapter["formatValue"];
  formatNarrowValue?: SetupEditorAdapter["formatNarrowValue"];
  wide: boolean;
  selected: boolean;
  changed: boolean;
  onFocus?: () => void;
  onHover?: () => void;
  onStep: (direction: 1 | -1) => void;
  onChange: (value: number | undefined) => void;
}) {
  const { number, label } = stepperText(row, value, wide ? formatValue : formatNarrowValue);
  const button = cn("h-full shrink-0 cursor-pointer rounded-xl", wide ? "w-[34px]" : "w-7", "text-app-text-secondary hover:bg-app-surface-hover hover:text-app-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent disabled:pointer-events-none disabled:text-app-text-dim disabled:opacity-40");
  return (
    <div className={cn("flex h-[34px] items-center rounded-xl bg-app-card-raised font-medium outline-2 -outline-offset-2 hover:bg-app-selected has-[input:focus-visible]:outline-app-accent", wide && "col-span-2", selected ? "outline-app-text" : "outline-transparent", changed ? "text-app-accent" : "text-app-text")} title={label && formatValue(row, value)} onPointerEnter={onHover} onFocus={onFocus}>
      <button type="button" className={button} aria-label={m.setup_editor_decrease({ setting: name })} disabled={steppedValue(row, value, -1) === undefined} onClick={() => onStep(-1)}>&minus;</button>
      <StepperField name={name} scale={row.scale} number={number} label={label} onChange={onChange} />
      <button type="button" className={button} aria-label={m.setup_editor_increase({ setting: name })} disabled={steppedValue(row, value, 1) === undefined} onClick={() => onStep(1)}>+</button>
    </div>
  );
}
