import { z } from "zod";

/**
 * Corner actions are the single contract between AI output, chat rendering and
 * replay focus. The model names a corner and a playback target only; every
 * boundary is resolved from loaded telemetry by the client.
 *
 * See SpeedHQ/RaceIQ#515.
 */

export const CORNER_ACTION_TARGETS = ["solo", "A", "B", "linked"] as const;
export type CornerActionTarget = (typeof CORNER_ACTION_TARGETS)[number];

/** Hard cap so a runaway response cannot flood the renderer. */
export const MAX_CORNER_ACTIONS = 20;

const SpanSchema = z
  .object({
    start: z.number().int().min(0),
    end: z.number().int().min(1),
  })
  .refine((span) => span.end > span.start, { message: "span.end must exceed span.start" });

export const CornerActionSchema = z.object({
  /** Stable per response; used to discard stale actions. */
  id: z.string().min(1).max(64),
  /** Canonical turn key or exact prompt label from the track roster. */
  cornerKey: z.string().min(1).max(160),
  /** Display text; canonical name when roster metadata exists. */
  label: z.string().min(1).max(80),
  target: z.enum(CORNER_ACTION_TARGETS),
  /**
   * Text field the span indexes, e.g. "verdict" or "corners[0].issue".
   * Omitted for chat, where the span indexes the assistant message text.
   */
  path: z.string().min(1).max(160).optional(),
  /** Character range within the referenced text (0-based, end exclusive). */
  span: SpanSchema,
});

export type CornerAction = z.infer<typeof CornerActionSchema>;

export const CornerActionsSchema = z.array(CornerActionSchema).max(MAX_CORNER_ACTIONS);

/**
 * Tolerant structured-output field: invalid entries are dropped individually so
 * the surrounding prose stays readable (issue acceptance: ordinary text stays).
 */
export const CornerActionsInputSchema = z.preprocess(
  (value) => parseCornerActions(value),
  z.array(CornerActionSchema).max(MAX_CORNER_ACTIONS),
);

export function parseCornerActions(value: unknown): CornerAction[] {
  if (!Array.isArray(value)) return [];
  const actions: CornerAction[] = [];
  for (const raw of value.slice(0, MAX_CORNER_ACTIONS)) {
    const parsed = CornerActionSchema.safeParse(raw);
    if (parsed.success) actions.push(parsed.data);
  }
  return actions;
}

export type CornerActionSpanPart =
  | { kind: "text"; text: string }
  | { kind: "action"; action: CornerAction; text: string };

const LABEL_SEPARATOR = /\s[·\-–—:|]\s|\s\(/;

function leadingTurnToken(value: string): string {
  return value.split(LABEL_SEPARATOR)[0]?.trim() ?? "";
}

function canonicalReference(value: string): string {
  const token = normalizeTurnToken(value);
  const match = /^(?:turn[\s:]*|t)(\d+)$/.exec(token);
  return match ? `t${match[1]}` : token;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function coversCornerReference(slice: string, action: CornerAction): boolean {
  const accepted = [action.cornerKey, action.label, leadingTurnToken(action.label), leadingTurnToken(action.cornerKey)]
    .filter((value) => value.length > 0)
    .map(canonicalReference);
  return accepted.includes(canonicalReference(slice));
}

function referenceCandidates(action: CornerAction): string[] {
  const base = [action.cornerKey, action.label, leadingTurnToken(action.label), leadingTurnToken(action.cornerKey)];
  const extras: string[] = [];
  for (const value of base) {
    const canonical = canonicalReference(value);
    const match = /^t(\d+)$/.exec(canonical);
    if (match) extras.push(`T${match[1]}`, `Turn ${match[1]}`);
  }
  return [...new Set([...base, ...extras].map((value) => value.trim()).filter((value) => value.length > 0))];
}

function relocateSpan(
  text: string,
  action: CornerAction,
  cursor: number,
  claimedStart: number,
): { start: number; end: number } | null {
  for (const candidate of referenceCandidates(action)) {
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}_])${escapeRegExp(candidate)}(?![\\p{L}\\p{N}_])`,
      "giu",
    );
    let best: { start: number; end: number } | null = null;
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      if (start < cursor) continue;
      if (!best || Math.abs(start - claimedStart) < Math.abs(best.start - claimedStart)) {
        best = { start, end: start + match[0].length };
      }
    }
    if (best) return best;
  }
  return null;
}

/**
 * Split response text around validated actions. Model-supplied offsets are
 * untrusted: a span is used only when it covers the corner reference, otherwise
 * the reference is relocated or the action dropped. Prose is never rewritten.
 */
export function splitCornerActionSpans(
  text: string,
  actions: readonly CornerAction[],
): CornerActionSpanPart[] {
  const usable = [...actions].sort((a, b) => a.span.start - b.span.start);

  const parts: CornerActionSpanPart[] = [];
  let cursor = 0;
  for (const action of usable) {
    const inRange = action.span.end <= text.length;
    const claimed = text.slice(action.span.start, action.span.end);
    const span =
      inRange && action.span.start >= cursor && coversCornerReference(claimed, action)
        ? action.span
        : relocateSpan(text, action, cursor, Math.min(action.span.start, text.length));
    if (!span) continue;
    if (span.start > cursor) parts.push({ kind: "text", text: text.slice(cursor, span.start) });
    parts.push({ kind: "action", action, text: text.slice(span.start, span.end) });
    cursor = span.end;
  }
  if (cursor < text.length) parts.push({ kind: "text", text: text.slice(cursor) });
  return parts;
}

/** A turn as the roster describes it. `key` is the canonical identity. */
export type TurnIdentity = {
  key: string;
  number: number;
  name?: string;
  aliases?: readonly string[];
};

export function normalizeTurnToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.。]+$/, "");
}

function candidatesFor(turn: TurnIdentity): string[] {
  const isRange = /^t\d+(-\d+)+$/.test(normalizeTurnToken(turn.key));
  const implicit = isRange ? [] : [`t${turn.number}`, `turn ${turn.number}`];
  const raw = [turn.key, ...implicit, turn.name, ...(turn.aliases ?? [])];
  return raw.filter((value): value is string => typeof value === "string" && value.length > 0).map(normalizeTurnToken);
}

/** Exact canonical lookup. Unknown or ambiguous keys resolve to null. */
export function resolveCornerKey(cornerKey: string, turns: readonly TurnIdentity[]): TurnIdentity | null {
  const key = normalizeTurnToken(cornerKey);
  if (key.length === 0) return null;
  const matches = turns.filter((turn) => normalizeTurnToken(turn.key) === key);
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Resolve a human reference such as `T1`, `Turn 10` or a corner name.
 * Exact tokens only: `T1` must never match `T10`.
 */
export function resolveTurnReference(reference: string, turns: readonly TurnIdentity[]): TurnIdentity | null {
  const token = normalizeTurnToken(reference);
  if (token.length === 0) return null;
  const matches = turns.filter((turn) => candidatesFor(turn).includes(token));
  return matches.length === 1 ? matches[0] : null;
}

// Code and existing links come first so turns inside them are skipped.
const TURN_REFERENCE =
  /```[\s\S]*?(?:```|$)|`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|(?<![A-Za-z0-9_])((?:turn\s+|t)\d+)((?:\s*[-–/]\s*(?:turn\s+|t)?\d+)*)(?![A-Za-z0-9_])/gi;

/**
 * Find every turn the text names (`T1`, `Turn 10`, `T12-13`, `T1 (Paddock Hill Bend)`)
 * that exists in the loaded roster, as actions ready to render as links.
 */
export function cornerReferences(text: string, turns: readonly TurnIdentity[], target: CornerActionTarget): CornerAction[] {
  if (turns.length === 0) return [];
  const actions: CornerAction[] = [];
  const pattern = new RegExp(TURN_REFERENCE);
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const [reference, first, rest] = match;
    if (!first) continue;
    const start = match.index;
    let end = start + reference.length;
    let turn = resolveCornerKey(`t${reference.match(/\d+/g)!.join("-")}`, turns);
    if (!turn && rest) {
      // Not one combined corner: link the first turn and look at the rest separately.
      end = start + first.length;
      turn = resolveCornerKey(`t${first.match(/\d+/)![0]}`, turns);
    }
    const name = turn && /^\s*\(([^()\n]+)\)/.exec(text.slice(end));
    if (turn && name && candidatesFor(turn).includes(normalizeTurnToken(name[1]))) end += name[0].length;
    pattern.lastIndex = end;
    if (turn) actions.push({ id: `ref-${start}`, cornerKey: turn.key, label: text.slice(start, end), target, span: { start, end } });
  }
  return actions;
}
