/**
 * Undo (docs/architecture/setup-engineer.md) — reverses the newest
 * not-yet-undone `experiment_actions` row for a session by applying its
 * `kind`-specific inverse, then flips `undone`. Shared by the HTTP endpoint
 * (`POST /api/experiments/:id/undo`) and the AI's `undo_last_action`
 * tool so both surfaces run identical logic.
 *
 * Idempotent by construction: `listActions(id, true)` only ever returns rows
 * with `undone=false`, so a second call naturally picks the next action back
 * (or finds nothing) rather than re-applying the same inverse.
 *
 * Guard (design issue F): undoing apply-changes/branch/add-base
 * soft-deletes the tuning-test node the action created. If laps have since
 * been driven on that node (or it grew children), those would be orphaned
 * onto a trashed node — so, like delete, the WHOLE subtree is soft-deleted
 * (laps survive on the trashed node; restore brings them back) and a warning
 * is returned instead of silently stranding anything.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@raceiq/db";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { experiments, experimentActions, experimentVersions, laps } from "@raceiq/db/schema";
import type { ExperimentAction } from "@raceiq/db/experiment-action-queries";

type WriteTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

interface UndoResult {
  ok: boolean;
  error?: string;
  undone: boolean;
  kind?: ExperimentAction["kind"];
  actionId?: number;
  warning?: string;
  headVersionId?: number | null;
}

export async function undoLastAction(sessionId: number, expectedHeadVersionId?: number | null): Promise<UndoResult> {
  const result = await withDatabaseWrite(() => db.transaction(async (tx) => {
    const session = await tx.select({ headVersionId: experiments.headVersionId })
      .from(experiments).where(eq(experiments.id, sessionId)).get();
    if (!session) return { error: "Tuning session not found" as const };
    if (expectedHeadVersionId !== undefined && session.headVersionId !== expectedHeadVersionId) {
      return { error: "stale-experiment-head" as const };
    }
    const action = await tx.select().from(experimentActions)
      .where(and(eq(experimentActions.experimentId, sessionId), eq(experimentActions.undone, false)))
      .orderBy(desc(experimentActions.id)).get();
    if (!action) return { action: null };
    const warning = await applyInverse(tx, sessionId, session.headVersionId, action);
    await tx.update(experimentActions).set({ undone: true }).where(and(
      eq(experimentActions.id, action.id), eq(experimentActions.experimentId, sessionId), eq(experimentActions.undone, false),
    )).run();
    const updatedSession = await tx.select({ headVersionId: experiments.headVersionId })
      .from(experiments).where(eq(experiments.id, sessionId)).get();
    return { action, warning, headVersionId: updatedSession?.headVersionId ?? null };
  }));
  if ("error" in result) return {
    ok: false, undone: false,
    error: result.error === "stale-experiment-head"
      ? "Experiment version changed during this turn. Refresh before undoing actions."
      : result.error,
  };
  if (!result.action) return { ok: true, undone: false };
  return { ok: true, undone: true, kind: result.action.kind as ExperimentAction["kind"], actionId: result.action.id, warning: result.warning, headVersionId: result.headVersionId };
}

interface UndoContext {
  tx: WriteTransaction;
  sessionId: number;
  headVersionId: number | null;
  payload: Record<string, unknown>;
}

const VERSION_CREATING_KINDS: ReadonlySet<string> = new Set(["apply-changes", "branch", "add-base"]);

const INVERSE_WRITES: ReadonlyMap<string, (undo: UndoContext) => Promise<void>> = new Map([
  ["import-laps", detachImportedLaps],
  ["set-head", ({ tx, sessionId, payload }: UndoContext) => moveHead(tx, sessionId, numberValue(payload.prevHeadTestId))],
  ["delete", restoreDeletedVersions],
  ["restore", trashRestoredVersions],
  ["rename-note", revertSessionDetails],
  ["edit-test-note", (undo: UndoContext) => revertVersionText(undo, { driverComment: stringOrNull(undo.payload.prevDriverComment) })],
  ["edit-test-notes", (undo: UndoContext) => revertVersionText(undo, { notes: stringOrNull(undo.payload.prevNotes) })],
  ["set-lap-excluded", revertLapExclusion],
]);

/** Applies the action's inverse writes; returns a warning when they trash more than the action created. */
async function applyInverse(
  tx: WriteTransaction,
  sessionId: number,
  headVersionId: number | null,
  action: typeof experimentActions.$inferSelect,
): Promise<string | undefined> {
  const payload = parsePayload(action.inversePayload);
  if (VERSION_CREATING_KINDS.has(action.kind)) {
    const warning = await trashCreatedVersion(tx, sessionId, numberValue(payload.versionId));
    await moveHead(tx, sessionId, numberValue(payload.prevHeadTestId));
    return warning;
  }
  await INVERSE_WRITES.get(action.kind)?.({ tx, sessionId, headVersionId, payload });
  return undefined;
}

async function detachImportedLaps({ tx, sessionId, payload }: UndoContext): Promise<void> {
  const lapIds = numberArray(payload.lapIds);
  if (lapIds.length) await tx.update(laps).set({ experimentId: null, experimentVersionId: null })
    .where(and(eq(laps.experimentId, sessionId), inArray(laps.id, lapIds))).run();
}

async function restoreDeletedVersions({ tx, sessionId, payload }: UndoContext): Promise<void> {
  if (numberValue(payload.rootTestId) == null) return;
  await setRecordedVersionsStatus(tx, sessionId, payload, "active");
  const prevHead = numberValue(payload.prevHeadTestId);
  // Legacy payloads used null for unchanged heads; moved heads always
  // had a non-null prior version.
  const headChanged = typeof payload.headChanged === "boolean"
    ? payload.headChanged
    : prevHead != null;
  if (headChanged) await moveHead(tx, sessionId, prevHead);
}

/** Trashes the versions again, and moves a head that would be trashed to its nearest live ancestor. */
async function trashRestoredVersions({ tx, sessionId, headVersionId, payload }: UndoContext): Promise<void> {
  const trashed = new Set(await setRecordedVersionsStatus(tx, sessionId, payload, "deleted"));
  if (headVersionId == null || !trashed.has(headVersionId)) return;
  const rows = await tx.select({ id: experimentVersions.id, parentVersionId: experimentVersions.parentVersionId, status: experimentVersions.status })
    .from(experimentVersions).where(eq(experimentVersions.experimentId, sessionId)).all();
  await moveHead(tx, sessionId, nearestLiveAncestor(rows, headVersionId, trashed));
}

function nearestLiveAncestor(
  rows: Pick<typeof experimentVersions.$inferSelect, "id" | "parentVersionId" | "status">[],
  versionId: number,
  trashed: ReadonlySet<number>,
): number | null {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const parentOf = (id: number) => byId.get(id)?.parentVersionId ?? null;
  const isTrashed = (id: number) => trashed.has(id) || byId.get(id)?.status === "deleted";
  let ancestorId = parentOf(versionId);
  while (ancestorId != null && isTrashed(ancestorId)) ancestorId = parentOf(ancestorId);
  return ancestorId;
}

async function revertSessionDetails({ tx, sessionId, payload }: UndoContext): Promise<void> {
  const updates: { name?: string; notes?: string | null; baseSetupPath?: string | null; status?: string } = {};
  if (typeof payload.name === "string") updates.name = payload.name;
  if ("notes" in payload) updates.notes = stringOrNull(payload.notes);
  if ("baseSetupPath" in payload) updates.baseSetupPath = stringOrNull(payload.baseSetupPath);
  if (typeof payload.status === "string") updates.status = payload.status;
  if (Object.keys(updates).length) await tx.update(experiments).set(updates).where(eq(experiments.id, sessionId)).run();
}

async function revertVersionText(
  { tx, sessionId, payload }: UndoContext,
  previous: { driverComment: string | null } | { notes: string | null },
): Promise<void> {
  const versionId = numberValue(payload.versionId);
  if (versionId == null) return;
  await tx.update(experimentVersions).set(previous)
    .where(and(eq(experimentVersions.id, versionId), eq(experimentVersions.experimentId, sessionId))).run();
}

async function revertLapExclusion({ tx, sessionId, payload }: UndoContext): Promise<void> {
  const lapId = numberValue(payload.lapId);
  if (lapId != null) await tx.update(laps).set({
    experimentExcluded: payload.prevExcluded === true ? 1 : null,
    experimentExcludedSource: "prevExcludedSource" in payload
      ? stringOrNull(payload.prevExcludedSource)
      : "manual",
  }).where(and(eq(laps.id, lapId), eq(laps.experimentId, sessionId))).run();
}

async function moveHead(tx: WriteTransaction, sessionId: number, headVersionId: number | null): Promise<void> {
  await tx.update(experiments).set({ headVersionId }).where(eq(experiments.id, sessionId)).run();
}

async function setVersionStatus(tx: WriteTransaction, sessionId: number, ids: number[], status: string): Promise<void> {
  if (ids.length) await tx.update(experimentVersions).set({ status }).where(and(
    eq(experimentVersions.experimentId, sessionId), inArray(experimentVersions.id, ids),
  )).run();
}

async function flipSubtree(tx: WriteTransaction, sessionId: number, rootId: number, status: string): Promise<number[]> {
  const rows = await tx.select({ id: experimentVersions.id, parentVersionId: experimentVersions.parentVersionId })
    .from(experimentVersions).where(eq(experimentVersions.experimentId, sessionId)).all();
  const children = new Map<number, number[]>();
  for (const row of rows) {
    if (row.parentVersionId == null) continue;
    const list = children.get(row.parentVersionId) ?? [];
    list.push(row.id);
    children.set(row.parentVersionId, list);
  }
  const ids: number[] = [];
  const visited = new Set<number>();
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    ids.push(id);
    stack.push(...(children.get(id) ?? []));
  }
  await setVersionStatus(tx, sessionId, ids, status);
  return ids;
}

/** Flips the versions the action recorded, or the root's whole subtree when it recorded no list. */
async function setRecordedVersionsStatus(tx: WriteTransaction, sessionId: number, payload: Record<string, unknown>, status: string): Promise<number[]> {
  if (Array.isArray(payload.testIds)) {
    const ids = numberArray(payload.testIds);
    await setVersionStatus(tx, sessionId, ids, status);
    return ids;
  }
  const rootId = numberValue(payload.rootTestId);
  return rootId == null ? [] : flipSubtree(tx, sessionId, rootId, status);
}

async function trashCreatedVersion(tx: WriteTransaction, sessionId: number, versionId: number | null): Promise<string | undefined> {
  if (versionId == null) return undefined;
  const version = await tx.select({ status: experimentVersions.status }).from(experimentVersions)
    .where(eq(experimentVersions.id, versionId)).get();
  if (!version || version.status === "deleted") return undefined;
  const lapCountRow = await tx.select({ count: sql<number>`COUNT(*)` }).from(laps)
    .where(and(eq(laps.experimentId, sessionId), eq(laps.experimentVersionId, versionId))).get();
  const rows = await tx.select({ parentVersionId: experimentVersions.parentVersionId }).from(experimentVersions)
    .where(eq(experimentVersions.experimentId, sessionId)).all();
  await flipSubtree(tx, sessionId, versionId, "deleted");

  const lapCount = Number(lapCountRow?.count ?? 0);
  const hasChildren = rows.some((row) => row.parentVersionId === versionId);
  return trashedContentsWarning(lapCount, hasChildren);
}

function trashedContentsWarning(lapCount: number, hasChildren: boolean): string | undefined {
  if (!lapCount && !hasChildren) return undefined;
  const details = [lapCount ? `${lapCount} lap${lapCount === 1 ? "" : "s"}` : null, hasChildren ? "child branches" : null].filter(Boolean);
  return `This version has ${details.join(" and ")} — undoing trashes them too; they're restorable from the trash.`;
}

function parsePayload(raw: string | null): Record<string, unknown> {
  if (raw == null) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function numberArray(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((item): item is number => typeof item === "number" && Number.isFinite(item)) : [];
}
