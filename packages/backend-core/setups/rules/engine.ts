/** Deterministic setup mutation and live knob inspection. */
import type { GameId } from "@raceiq/shared/games/ids";
import type { TuneIntent, TuneMagnitude } from "@raceiq/game-sdk/ai/schemas";
import { getSvmFieldAccess } from "@raceiq/game-lmu-metadata/setups/capabilities";
import { getSvmFieldDescriptor } from "@raceiq/game-lmu-metadata/setups/fields";
import { parseSVM, writeSVM, type SvmDocument, type SvmEdit } from "@raceiq/game-lmu-metadata/setups/svm";
import { getRuleTable, type FieldDef } from "@raceiq/game-sdk/setups/rules/catalog";

const LMU_CLICK_STEP: Record<TuneMagnitude, number> = { small: 1, medium: 2, large: 4 };

function isPathContainer(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object";
}

function getByPath(obj: unknown, path: string): unknown {
  let current = obj;
  for (const segment of path.split(".")) {
    if (!isPathContainer(current)) return undefined;
    current = current[segment];
  }
  return current;
}

function setByPath(obj: unknown, path: string, value: number): boolean {
  const segments = path.split(".");
  let current = obj;
  for (let i = 0; i < segments.length - 1; i++) {
    if (!isPathContainer(current)) return false;
    current = current[segments[i]];
  }
  if (!isPathContainer(current)) return false;
  current[segments[segments.length - 1]] = value;
  return true;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export interface AppliedChange {
  component: string;
  /** Every JSON path this knob wrote; symmetric pairs move together. */
  paths: string[];
  from: number;
  to: number;
  direction: TuneIntent["direction"];
  reason: string;
}

export interface ApplyResult<T = unknown> {
  /** Mutated deep clone of input setup. */
  setup: T;
  applied: AppliedChange[];
  skipped: { component: string; reason: string }[];
}

interface LmuChange {
  id: string;
  component: string;
  from: number;
  to: number;
  direction: TuneIntent["direction"];
  reason: string;
}

function lmuComponentName(id: string): string | null {
  const field = getSvmFieldDescriptor(id);
  return field ? `${field.label} (${id})` : null;
}

function clickIndexProblem(from: number, to: number): string | null {
  if (!Number.isSafeInteger(from) || from < 0) return "Current SVM click index is invalid";
  if (to < 0) return "At minimum SVM click index (0)";
  return Number.isSafeInteger(to) ? null : "Change exceeds safe SVM click index";
}

/** Resolve one intent against the running click indices, or explain why it is skipped. */
function planLmuChange(setup: SvmDocument, indices: ReadonlyMap<string, number>, intent: TuneIntent): LmuChange | { skipReason: string } {
  const { component, direction, magnitude, reason } = intent;
  const id = [...setup.settings.keys()].find((key) => lmuComponentName(key) === component);
  if (id === undefined) return { skipReason: "Unknown or unavailable LMU setting" };
  const access = getSvmFieldAccess(setup, id);
  if (!access.editable) return { skipReason: access.reason ?? "Setting is not editable" };
  const from = indices.get(id)!;
  const clicks = LMU_CLICK_STEP[magnitude];
  const to = from + (direction === "increase" ? clicks : -clicks);
  const problem = clickIndexProblem(from, to);
  return problem ? { skipReason: problem } : { id, component, from, to, direction, reason };
}

function collectLmuEdits(setup: SvmDocument, indices: ReadonlyMap<string, number>, pending: readonly LmuChange[]): { edits: SvmEdit[]; applied: AppliedChange[] } {
  const applied: AppliedChange[] = [];
  const edits: SvmEdit[] = [];
  for (const [id, finalIndex] of indices) {
    const originalIndex = setup.settings.get(id)!.index;
    if (finalIndex === originalIndex) continue;
    edits.push({ id, delta: finalIndex - originalIndex });
    applied.push(...pending
      .filter((change) => change.id === id)
      .map(({ component, from, to, direction, reason }) => ({
        component, paths: [id], from, to, direction, reason,
      })));
  }
  return { edits, applied };
}

/** LMU has no rule table: each editable SVM setting is a knob that moves in click indices. */
function applyLmuIntents(currentSetup: unknown, intents: TuneIntent[]): ApplyResult<SvmDocument> {
  const setup = currentSetup as SvmDocument;
  const skipped: { component: string; reason: string }[] = [];
  const indices = new Map([...setup.settings].map(([id, setting]) => [id, setting.index]));
  const pending: LmuChange[] = [];
  for (const intent of intents) {
    const change = planLmuChange(setup, indices, intent);
    if ("skipReason" in change) {
      skipped.push({ component: intent.component, reason: change.skipReason });
      continue;
    }
    indices.set(change.id, change.to);
    pending.push(change);
  }

  const { edits, applied } = collectLmuEdits(setup, indices, pending);
  for (const change of pending) {
    if (indices.get(change.id) === setup.settings.get(change.id)!.index) {
      skipped.push({ component: change.component, reason: "Net change is zero after requested changes" });
    }
  }
  if (!edits.length) return { setup, applied, skipped };
  const parsed = parseSVM(writeSVM(setup, edits));
  if (!parsed.ok) throw new Error(`Could not patch LMU setup: ${parsed.error}`);
  return { setup: parsed.document, applied, skipped };
}

/** Apply intents to a deep clone, preserving whole-knob and clamp semantics. */
export function applyIntents<T>(
  gameId: GameId,
  currentSetup: T,
  intents: TuneIntent[],
  carModel?: string,
): ApplyResult<T> {
  if (gameId === "lmu") return applyLmuIntents(currentSetup, intents) as ApplyResult<T>;
  const setup = structuredClone(currentSetup);
  const table = getRuleTable(gameId, carModel);
  const applied: AppliedChange[] = [];
  const skipped: { component: string; reason: string }[] = [];

  if (!table) {
    return {
      setup,
      applied,
      skipped: intents.map((intent) => ({ component: intent.component, reason: `No rules for game ${gameId}` })),
    };
  }

  for (const intent of intents) {
    const def = table[intent.component];
    if (!def) {
      skipped.push({ component: intent.component, reason: "Unknown component" });
      continue;
    }

    // Read every path first: one missing/non-numeric path skips whole knob.
    const firstPath = def.paths[0];
    const current = getByPath(setup, firstPath);
    if (!isFiniteNumber(current)) {
      skipped.push({ component: intent.component, reason: `Missing/invalid value at ${firstPath}` });
      continue;
    }
    let badPath: string | undefined;
    for (let i = 1; i < def.paths.length; i++) {
      const path = def.paths[i];
      if (!isFiniteNumber(getByPath(setup, path))) {
        badPath = path;
        break;
      }
    }
    if (badPath) {
      skipped.push({ component: intent.component, reason: `Missing/invalid value at ${badPath}` });
      continue;
    }

    const delta = def.step[intent.magnitude] * (intent.direction === "increase" ? 1 : -1);
    let next = current + delta;
    if (def.integer !== false) next = Math.round(next);
    next = Math.max(def.min, Math.min(def.max, next));
    if (next === current) {
      skipped.push({ component: intent.component, reason: "At clamp limit — no change" });
      continue;
    }

    let writeFailed: string | undefined;
    for (const path of def.paths) {
      if (!setByPath(setup, path, next)) {
        writeFailed = path;
        break;
      }
    }
    if (writeFailed) {
      skipped.push({ component: intent.component, reason: `Write failed at ${writeFailed}` });
      continue;
    }

    applied.push({
      component: intent.component,
      paths: def.paths,
      from: current,
      to: next,
      direction: intent.direction,
      reason: intent.reason,
    });
  }

  return { setup, applied, skipped };
}

export interface KnobState {
  component: string;
  /** Current raw value from first path; symmetric pairs share one value. */
  current: number | null;
  min: number;
  max: number;
}

function knobState(component: string, def: FieldDef, setup: unknown): KnobState {
  const raw = getByPath(setup, def.paths[0]);
  return {
    component,
    current: isFiniteNumber(raw) ? raw : null,
    min: def.min,
    max: def.max,
  };
}

/** Knob states for every component exposed by game/car catalog. */
export function getAllKnobStates(gameId: GameId, setup: unknown, carModel?: string): KnobState[] {
  const table = getRuleTable(gameId, carModel);
  if (!table) return [];
  return Object.entries(table).map(([component, def]) => knobState(component, def, setup));
}

export interface KnobDescription extends Omit<KnobState, "min" | "max"> {
  /** Null when the game exposes no range. */
  min: number | null;
  max: number | null;
  /** Native step sizes used by preview/apply. */
  step: Record<TuneMagnitude, number>;
}

/** Full grounded knob list for Setup Engineer. */
export function describeKnobs(gameId: GameId, setup: unknown, carModel?: string): KnobDescription[] {
  if (gameId === "lmu") {
    const document = setup as SvmDocument;
    return [...document.settings.values()].flatMap((setting) => {
      const component = lmuComponentName(setting.id);
      if (!component || !getSvmFieldAccess(document, setting.id).editable) return [];
      return [{ component, current: setting.index, min: null, max: null, step: LMU_CLICK_STEP }];
    });
  }
  const table = getRuleTable(gameId, carModel);
  if (!table) return [];
  return Object.entries(table).map(([component, def]) => ({
    ...knobState(component, def, setup),
    step: def.step,
  }));
}
