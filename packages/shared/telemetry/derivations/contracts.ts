import type { TelemetryLinkKind } from "../catalog/contracts";

type DerivationMissingDataPolicy =
  | "unavailable"
  | "hold-last"
  | "interpolate"
  | "partial";

export type MappingStatus = TelemetryLinkKind;

interface MappingInputRequirement {
  semanticId: string;
  acceptedMappings: readonly MappingStatus[];
  required: boolean;
}

interface DerivationOutput {
  semanticId: string;
  unit: string;
  valueType: "number" | "boolean" | "enum" | "string";
}

interface DerivationWindow {
  durationMs?: number;
  samples?: number;
  alignment: "event-time" | "frame-order";
}

interface DerivationResultValue<T> {
  state: "ok";
  value: T;
}

interface DerivationResultUnavailable {
  state: "missing" | "invalid" | "not-applicable" | "error";
  reason?: string;
}

export type DerivationResult<T = unknown> =
  | DerivationResultValue<T>
  | DerivationResultUnavailable;

export interface DerivationContext {
  number(semanticId: string): number | undefined;
  boolean(semanticId: string): boolean | undefined;
  /** Indexed per-competitor (or other collection) values; entries are untouched source values. */
  array(semanticId: string): ArrayLike<unknown> | undefined;
  text(semanticId: string): string | undefined;
  unavailable(reason?: string): DerivationResult;
  value<T>(value: T): DerivationResult<T>;
}

export interface TelemetryDerivation {
  readonly id: string;
  readonly version: string;
  readonly output: DerivationOutput;
  readonly inputs: readonly MappingInputRequirement[];
  readonly window?: DerivationWindow;
  readonly missingDataPolicy: DerivationMissingDataPolicy;
  readonly deterministic: boolean;
  readonly codeHash: string;
  evaluate(context: DerivationContext): DerivationResult;
}
