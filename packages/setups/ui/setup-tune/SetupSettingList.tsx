import { type ReactNode, useState } from "react";
import type { SetupContentRow } from "@raceiq/shared/racing/setups/content";
import { m } from "@raceiq/client-platform/messages";
import { cn } from "@raceiq/frontend-pure/class-names";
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
  onSelect: (knob: string) => void;
  onHover: (knob: string | null) => void;
  onStep: (cell: SetupCell, direction: 1 | -1) => void;
  onChange: KnobChange;
}

/** Every setting of the car, grouped, with the ones the car view cannot show folded away. */
export function SetupSettingList({ rows, ...rowProps }: SettingRowsProps & { rows: EditorRows }) {
  const { groups, more, fixed } = rows;
  const { settings, formatValue, onHover, onChange } = rowProps;
  return (
    <section className="order-2 flex shrink-0 flex-col px-4 pt-4 @5xl/editor:order-1 @5xl/editor:min-h-0" onPointerLeave={() => onHover(null)}>
      <div className="min-h-0 pb-6 @5xl/editor:flex-1 @5xl/editor:overflow-y-auto">
        {groups.map((group) => <SettingGroup key={group.title} group={group} {...rowProps} />)}
        {more.length > 0 && (
          <Extra title={m.setup_editor_more_settings()}>
            {more.map(({ section, row }) => <MoreSetting key={row.knob} section={section} row={row} value={settings[row.knob!]} formatValue={formatValue} onChange={onChange} />)}
          </Extra>
        )}
        {fixed.length > 0 && (
          <Extra title={m.setup_editor_fixed_settings()}>
            {fixed.map(({ section, row }, index) => (
              <SettingGrid key={`${section} ${row.label} ${index}`} className="min-h-7 text-app-detail text-app-text-muted">
                <span className="truncate" title={`${section} ${row.label}`}>{row.label}</span>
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
    <section aria-label={group.title} className="mb-2">
      <SettingGrid className="mb-1 border-b border-app-border pb-1.5">
        <h2 className={cn("text-app-body", !group.paired && "col-span-3")}>{group.title}</h2>
        {group.paired && <><span className="text-center text-app-label text-app-text-muted">{m.setup_editor_front()}</span><span className="text-center text-app-label text-app-text-muted">{m.setup_editor_rear()}</span></>}
      </SettingGrid>
      {group.rows.map((row) => <SettingRow key={row.label} row={row} {...rowProps} />)}
    </section>
  );
}

function SettingRow({ row, settings, formatValue, formatNarrowValue, activeKnob, selectedKnob, onSelect, onHover, onStep, onChange }: SettingRowsProps & { row: EditorRows["groups"][number]["rows"][number] }) {
  return (
    <SettingGrid className={cn("min-h-7 text-app-detail", row.cells.some((cell) => cell.knob === activeKnob) ? "text-app-text" : "text-app-text-secondary")}>
      <span className="truncate" title={row.label} onPointerEnter={() => onHover(row.cells[0]!.knob)}>{row.label}</span>
      {row.cells.map((cell) => (
        <Stepper key={cell.knob} name={cell.name} row={cell.source} value={settings[cell.knob]} formatValue={formatValue} formatNarrowValue={formatNarrowValue} wide={cell.column === "full"} selected={cell.knob === selectedKnob} onFocus={() => onSelect(cell.knob)} onHover={() => onHover(cell.knob)} onStep={(direction) => onStep(cell, direction)} onChange={(value) => onChange(cell.knob, value)} />
      ))}
    </SettingGrid>
  );
}

/** A setting without a place on the car. */
function MoreSetting({ section, row, value, formatValue, onChange }: { section: string; row: SetupContentRow; value: unknown; formatValue: SetupEditorAdapter["formatValue"]; onChange: KnobChange }) {
  const label = `${section} ${row.label}`;
  const step = (direction: 1 | -1) => {
    const next = steppedValue(row, value, direction);
    if (next !== undefined) onChange(row.knob!, next);
  };
  return (
    <SettingGrid className="min-h-7 text-app-detail text-app-text-secondary">
      <span className="truncate" title={label}>{row.label}</span>
      <Stepper name={label} row={row} value={value} formatValue={formatValue} wide selected={false} onStep={step} onChange={(next) => onChange(row.knob!, next)} />
    </SettingGrid>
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

function stepperText(row: SetupContentRow, value: unknown, format: SetupEditorAdapter["formatValue"]) {
  const number = displayValue(row, value);
  const text = number && withoutUnit(row, format(row, value));
  /** Text the number field cannot hold; shown over it until the field is edited. */
  const label = text === number ? undefined : text;
  return { number, label };
}

function StepperField({ name, scale, number, label, onFocus, onChange }: ReturnType<typeof stepperText> & {
  name: string;
  scale: SetupContentRow["scale"];
  onFocus?: () => void;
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
        className={cn("peer w-full min-w-0 [appearance:textfield] bg-transparent text-center tabular-nums outline-none [&::-webkit-inner-spin-button]:appearance-none", label && "text-transparent focus:text-app-text")}
        value={draft ?? number}
        placeholder="&mdash;"
        onFocus={onFocus}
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

function Stepper({ name, row, value, formatValue, formatNarrowValue = formatValue, wide, selected, onFocus, onHover, onStep, onChange }: {
  name: string;
  row: SetupContentRow;
  value: unknown;
  formatValue: SetupEditorAdapter["formatValue"];
  formatNarrowValue?: SetupEditorAdapter["formatNarrowValue"];
  wide: boolean;
  selected: boolean;
  onFocus?: () => void;
  onHover?: () => void;
  onStep: (direction: 1 | -1) => void;
  onChange: (value: number | undefined) => void;
}) {
  const { number, label } = stepperText(row, value, wide ? formatValue : formatNarrowValue);
  const button = cn("h-full shrink-0", wide ? "w-7" : "w-5", "text-app-text-secondary hover:text-app-text disabled:text-app-text-dim disabled:opacity-40");
  return (
    <div className={cn("flex h-6.5 items-center rounded-xs border bg-app-surface text-app-text", wide && "col-span-2", selected ? "border-app-text" : "border-transparent hover:bg-app-surface-hover")} title={label && formatValue(row, value)} onPointerEnter={onHover}>
      <button type="button" className={button} aria-label={m.setup_editor_decrease({ setting: name })} disabled={steppedValue(row, value, -1) === undefined} onClick={() => onStep(-1)}>&minus;</button>
      <StepperField name={name} scale={row.scale} number={number} label={label} onFocus={onFocus} onChange={onChange} />
      <button type="button" className={button} aria-label={m.setup_editor_increase({ setting: name })} disabled={steppedValue(row, value, 1) === undefined} onClick={() => onStep(1)}>+</button>
    </div>
  );
}
