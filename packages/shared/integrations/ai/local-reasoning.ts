export const LOCAL_REASONING_OPTIONS = ["on", "off"] as const;
export type LocalReasoningOption = (typeof LOCAL_REASONING_OPTIONS)[number];

/** What an LM Studio model says about its thinking control. */
export interface LocalModelReasoning {
  /** Advertised and known options, in on/off order, never empty. */
  allowedOptions: LocalReasoningOption[];
  /** Null when the server names no default, or one it does not offer. */
  default: LocalReasoningOption | null;
  /** Options whose request value passed the live check. */
  selectable: LocalReasoningOption[];
}

/** A chosen option with the server and model it was checked on, so it can never apply to another one. */
export interface LocalReasoningSelection {
  endpoint: string;
  model: string;
  option: LocalReasoningOption;
}

export const DEFAULT_LOCAL_ENDPOINT = "http://localhost:1234/v1";

export function normalizeLocalEndpoint(endpoint: string | undefined): string {
  return endpoint?.trim().replace(/\/+$/, "") || DEFAULT_LOCAL_ENDPOINT;
}

export function selectionApplies(
  selection: LocalReasoningSelection | null | undefined,
  endpoint: string | undefined,
  model: string,
): selection is LocalReasoningSelection {
  return !!selection && selection.model === model
    && normalizeLocalEndpoint(selection.endpoint) === normalizeLocalEndpoint(endpoint);
}

export function isSameSelection(a: LocalReasoningSelection | null, b: LocalReasoningSelection | null): boolean {
  if (!a || !b) return a === b;
  return a.option === b.option && selectionApplies(a, b.endpoint, b.model);
}
