import { useEffect, useId, useState, type ComponentProps, type ReactNode } from "react";
import { useRaceStrategyHost } from "./host";

const INTEGER = /^\d+$/;
const DECIMAL = /^(\d+(\.\d*)?|\.\d+)$/;

function parseNumber(text: string, min: number, max: number, integer: boolean): number | null {
  const trimmed = text.trim();
  if (!(integer ? INTEGER : DECIMAL).test(trimmed)) return null;
  const parsed = Number(trimmed);
  return parsed >= min && parsed <= max ? parsed : null;
}

function formatNumber(value: number | null): string {
  return value == null || !Number.isFinite(value) ? "" : String(Number(value.toPrecision(12)));
}

function applyText(text: string, min: number, max: number, integer: boolean, onCommit: (value: number) => void, onClear?: () => void): void {
  const next = parseNumber(text, min, max, integer);
  if (next != null) onCommit(next);
  else onClear?.();
}

function useNumberFieldState(value: number | null, min: number, max: number, integer: boolean) {
  const [text, setText] = useState(() => formatNumber(value));
  useEffect(() => {
    if (parseNumber(text, min, max, integer) !== value) setText(formatNumber(value));
  }, [value]);
  return [text, setText, parseNumber(text, min, max, integer)] as const;
}

type NumberFieldProps = Omit<ComponentProps<"input">, "value" | "onChange" | "type" | "min" | "max" | "step"> & {
  label: ReactNode;
  labelClassName?: string;
  value: number | null;
  min: number;
  max?: number;
  integer?: boolean;
  onCommit(value: number): void;
  /** Present for optional fields: empty or invalid text clears the model value instead of leaving the last valid one. */
  onClear?(): void;
  invalidMessage?: string;
};

/** Keeps the typed text locally; the model only receives values that parse and fall in range. */
export function NumberField({ label, labelClassName = "min-w-0 text-app-detail", value, min, max = Number.POSITIVE_INFINITY, integer = false, onCommit, onClear, invalidMessage, onBlur, ...rest }: NumberFieldProps) {
  const { Input } = useRaceStrategyHost();
  const messageId = useId();
  const [text, setText, parsed] = useNumberFieldState(value, min, max, integer);
  const empty = text.trim() === "";
  const invalid = parsed == null && !(onClear && empty);
  const showMessage = invalid && invalidMessage != null;
  return <>
    <label className={labelClassName}>{label}<Input {...rest} type="text" inputMode={integer ? "numeric" : "decimal"} value={text}
      aria-invalid={invalid || rest["aria-invalid"] || undefined} aria-describedby={showMessage ? messageId : rest["aria-describedby"]}
      onChange={(event) => {
        setText(event.target.value);
        applyText(event.target.value, min, max, integer, onCommit, onClear);
      }}
      onBlur={(event) => {
        setText(formatNumber(value));
        onBlur?.(event);
      }} /></label>
    {showMessage && <p id={messageId} role="alert" className="mt-1 text-app-compact text-status-warning">{invalidMessage}</p>}
  </>;
}
