import { useId, useState, type ReactNode } from "react";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Label } from "@raceiq/client-ui/label";
import { NativeSelect } from "@raceiq/client-ui/native-select";

interface FieldProps<T> {
  label: string;
  value: T;
  onChange(value: T): void;
  /** The driver let go of the control. */
  onSettle(): void;
}

function Row({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="grid min-h-8 min-w-0 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2">
      <Label htmlFor={id} className="text-app-label text-app-text-secondary">{label}</Label>
      {children}
    </div>
  );
}

export function ColorField({ label, value, onChange, onSettle }: FieldProps<string>) {
  const id = useId();
  return (
    <Row id={id} label={label}>
      <span className="flex items-center gap-2">
        <input id={id} type="color" value={value} onChange={(event) => onChange(event.target.value)} onBlur={onSettle} className="h-8 w-14 cursor-pointer rounded border border-app-border-input bg-transparent p-0.5" />
        <span className="font-mono text-app-label text-app-text-muted">{value.toUpperCase()}</span>
      </span>
    </Row>
  );
}

/** A colour the layer can do without. */
export function OptionalColorField({ label, colorLabel, value, initial, onChange, onSettle }: FieldProps<string | null> & { colorLabel: string; initial: string }) {
  const id = useId();
  return (
    <div className="space-y-1">
      <Row id={id} label={label}>
        <input id={id} type="checkbox" checked={value !== null} onChange={(event) => { onChange(event.target.checked ? initial : null); onSettle(); }} className="size-4 accent-app-accent" />
      </Row>
      {value !== null && <ColorField label={colorLabel} value={value} onChange={onChange} onSettle={onSettle} />}
    </div>
  );
}

interface RangeFieldProps extends FieldProps<number> {
  min: number;
  max: number;
  step: number;
  /** The value as the driver reads it. */
  format(value: number): string;
}

export function RangeField({ label, value, min, max, step, format, onChange, onSettle }: RangeFieldProps) {
  const id = useId();
  return (
    <Row id={id} label={label}>
      <span className="flex min-w-0 items-center gap-2">
        <input id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={format(value)} onChange={(event) => onChange(Number(event.target.value))} onPointerUp={onSettle} onBlur={onSettle} className="min-w-0 flex-1 accent-app-accent" />
        <span className="w-14 shrink-0 text-right text-app-label tabular-nums text-app-text-muted">{format(value)}</span>
      </span>
    </Row>
  );
}

export function ChoiceField<T extends string>({ label, value, options, onChange, onSettle }: FieldProps<T> & { options: Record<T, () => string> }) {
  const id = useId();
  return (
    <Row id={id} label={label}>
      <NativeSelect id={id} value={value} onChange={(event) => { onChange(event.target.value as T); onSettle(); }}>
        {(Object.keys(options) as T[]).map((option) => <option key={option} value={option}>{options[option]()}</option>)}
      </NativeSelect>
    </Row>
  );
}

/** Keeps what is being typed, and passes on only text that `accepts` allows. */
export function TextField({ label, value, maxLength, inputMode, accepts, onChange, onSettle }: FieldProps<string> & {
  maxLength: number;
  inputMode?: "numeric";
  accepts(text: string): boolean;
}) {
  const id = useId();
  const [typed, setTyped] = useState<string>();
  return (
    <Row id={id} label={label}>
      <AppInput id={id} value={typed ?? value} maxLength={maxLength} inputMode={inputMode} aria-invalid={typed !== undefined && !accepts(typed.trim())} className="min-w-0"
        onChange={(event) => {
          const text = event.target.value;
          setTyped(text);
          if (accepts(text.trim())) onChange(text.trim());
        }}
        onBlur={() => { setTyped(undefined); onSettle(); }} />
    </Row>
  );
}
