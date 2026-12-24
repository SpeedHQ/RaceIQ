import { join } from "node:path";
import Database from "libsql";
import { runtime } from "../config/runtime";
import { expect, type APIRequestContext, type APIResponse, type BrowserContext, type Page } from "@playwright/test";

import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";

export type SessionRow = Pick<SessionMeta, "id" | "source" | "notes" | "captureSplit">;

export type DisposableImport = {
  sessionIds: number[];
  lapIds: number[];
  note: string;
};

export async function sessionsFor(request: APIRequestContext, gameId: GameId): Promise<SessionRow[]> {
  const response = await request.get(`/api/sessions?gameId=${gameId}`);
  expect(response.ok(), `${gameId} session list`).toBe(true);
  return (await response.json()) as SessionRow[];
}

export async function lapsFor(request: APIRequestContext, gameId: GameId): Promise<LapMeta[]> {
  const response = await request.get(`/api/laps?gameId=${gameId}`);
  expect(response.ok(), `${gameId} lap list`).toBe(true);
  return (await response.json()) as LapMeta[];
}
async function waitForDisposableSplits(request: APIRequestContext, sessionIds: number[], gameId: GameId, requireReady: boolean): Promise<void> {
  await expect.poll(async () => {
    const sessions = await sessionsFor(request, gameId);
    return sessionIds.map((id) => {
      const session = sessions.find((candidate) => candidate.id === id);
      if (!session) return requireReady ? "missing" : "settled";
      const phase = session.captureSplit?.phase;
      if (phase === "ready" || (!requireReady && (phase === "failed" || phase === undefined))) return "settled";
      return phase ?? "not-queued";
    });
  }, { message: "disposable capture split publication settles before use or deletion", timeout: 60_000, intervals: [100, 250, 500] })
    .toEqual(sessionIds.map(() => "settled"));
}

async function postImportWithAdmissionRetry(request: APIRequestContext, label: string, buffer: Buffer): Promise<APIResponse> {
  const result: { response?: APIResponse } = {};
  await expect.poll(async () => {
    const importResponse = await request.post("/api/laps/import", {
      multipart: {
        file: {
          name: `${label}.bin.gz`,
          mimeType: "application/octet-stream",
          buffer,
        },
        ownership: "mine",
      },
    });
    if (importResponse.ok()) {
      result.response = importResponse;
      return true;
    }
    const body = await importResponse.text();
    if (importResponse.status() === 500) {
      try {
        const error = JSON.parse(body) as { error?: string; details?: string };
        if (error.error === "Failed to import file" && error.details === "Recording storage operation is active") return false;
      } catch {
        // Non-JSON failures are not storage admission conflicts.
      }
    }
    throw new Error(`disposable lap import failed: status ${importResponse.status()}, body: ${body}`);
  }, { message: "wait for recording storage admission before disposable import", timeout: 120_000, intervals: [250, 500, 1_000] }).toBe(true);
  if (!result.response) throw new Error("Disposable lap import did not return a response");
  return result.response;
}

/**
 * Imports `count` copies of one capture: the source is listed and exported once,
 * imports run with bounded concurrency, and notes plus split readiness are
 * checked with one list call each. Pass `waitForSplits: false` when the test does not need lap artifacts; cleanDisposables retries deletion while a split is active. Returns one DisposableImport per copy.
 */
export async function importDisposableLaps(request: APIRequestContext, gameId: GameId, label: string, count: number, sourceLapId?: number, transformCapture?: (source: Buffer) => Buffer, options: { concurrency?: number; waitForSplits?: boolean } = {}): Promise<DisposableImport[]> {
  const { concurrency = 4, waitForSplits = true } = options;
  const [sessionsBefore, available] = await Promise.all([sessionsFor(request, gameId), lapsFor(request, gameId)]);
  const replayable = available.filter((lap) => lap.telemetryAvailable && (lap.rawFrameCount ?? 0) > 0);
  // The smallest capture keeps each disposable import, and its lap detection, as cheap as possible.
  const source = sourceLapId == null
    ? replayable.filter((lap) => lap.isValid).sort((a, b) => a.rawFrameCount! - b.rawFrameCount! || a.id - b.id)[0]
    : replayable.find((lap) => lap.id === sourceLapId);
  expect(source, `${gameId} needs a valid lap with an available raw capture for disposable import`).toBeDefined();

  const exportResponse = await request.get(`/api/laps/${source!.id}/export-bin`, { timeout: 30_000 });
  expect(exportResponse.ok(), "seeded lap export for disposable import").toBe(true);
  const exported = await exportResponse.body();
  const buffer = transformCapture ? transformCapture(exported) : exported;
  const beforeIds = new Set(sessionsBefore.map((session) => session.id));

  const disposables: DisposableImport[] = [];
  const importOne = async (): Promise<void> => {
    const importResponse = await postImportWithAdmissionRetry(request, label, buffer);
    expect(importResponse.ok(), "disposable lap import").toBe(true);
    const imported = (await importResponse.json()) as { laps?: { lapId: number; sessionId: number }[] };
    const lapIds = imported.laps?.map((lap) => lap.lapId) ?? [];
    expect(lapIds.length, "disposable import lap ids").toBeGreaterThan(0);
    // Other tests can import concurrently: a before/after list difference can
    // capture their sessions and overwrite the note they are searching for.
    const sessionIds = [...new Set(imported.laps!.map((lap) => lap.sessionId))];
    expect(sessionIds.length, "disposable import session ids").toBeGreaterThan(0);
    for (const sessionId of sessionIds) {
      expect(Number.isInteger(sessionId), "import returns a session id").toBe(true);
      expect(beforeIds.has(sessionId), "import must not reuse a preexisting session").toBe(false);
    }
    // Registered before any await that can fail so the catch below owns it.
    disposables.push({ sessionIds, lapIds, note: `seeded-e2e-disposable-${label}-${crypto.randomUUID()}` });
  };

  try {
    let remaining = count;
    await Promise.all(Array.from({ length: Math.min(concurrency, count) }, async () => {
      while (remaining > 0) {
        remaining--;
        await importOne();
      }
    }));
    await Promise.all(disposables.flatMap((disposable) => disposable.sessionIds.map(async (sessionId) => {
      const noteResponse = await request.patch(`/api/sessions/${sessionId}/notes`, { data: { notes: disposable.note } });
      expect(noteResponse.ok(), `label disposable session ${sessionId}`).toBe(true);
    })));
    const sessionsAfter = await sessionsFor(request, gameId);
    for (const disposable of disposables) {
      for (const sessionId of disposable.sessionIds) {
        expect(sessionsAfter.find((session) => session.id === sessionId)?.notes, `persisted note for disposable session ${sessionId}`).toBe(disposable.note);
      }
    }
    if (waitForSplits) await waitForDisposableSplits(request, disposables.flatMap((disposable) => disposable.sessionIds), gameId, true);
    return disposables;
  } catch (error) {
    // The caller cannot clean up until this helper returns its owned IDs.
    await cleanDisposables(request, disposables, gameId);
    throw error;
  }
}

export async function importDisposableLap(request: APIRequestContext, gameId: GameId, label: string, sourceLapId?: number, transformCapture?: (source: Buffer) => Buffer): Promise<DisposableImport> {
  return (await importDisposableLaps(request, gameId, label, 1, sourceLapId, transformCapture))[0]!;
}

/** Bulk-deletes every disposable's sessions, retrying while a capture split is active (409), and verifies nothing remains. Queued splits are dropped by the delete. */
export async function cleanDisposables(request: APIRequestContext, disposables: readonly DisposableImport[], gameId: GameId = "fm-2023"): Promise<void> {
  const sessionIds = disposables.flatMap((disposable) => disposable.sessionIds);
  if (sessionIds.length === 0) return;
  await expect.poll(async () => {
    const present = new Set((await sessionsFor(request, gameId)).map((session) => session.id));
    const ids = sessionIds.filter((id) => present.has(id));
    if (ids.length === 0) return "deleted";
    const sessionsCleanup = await request.post("/api/sessions/bulk-delete", { data: { ids } });
    if (sessionsCleanup.ok()) return "deleted";
    const body = await sessionsCleanup.text();
    if (sessionsCleanup.status() === 409) return "capture-active";
    throw new Error(`cleanup disposable sessions: status ${sessionsCleanup.status()}, body: ${body}`);
  }, { message: "disposable sessions delete once no capture split is active", timeout: 60_000, intervals: [100, 250, 500] }).toBe("deleted");
  const [remaining, remainingLaps] = await Promise.all([sessionsFor(request, gameId), lapsFor(request, gameId)]);
  const remainingSessionIds = new Set(remaining.map((session) => session.id));
  const remainingLapIds = new Set(remainingLaps.map((lap) => lap.id));
  for (const id of sessionIds) expect(remainingSessionIds.has(id), `disposable session ${id} should be absent after cleanup`).toBe(false);
  for (const id of disposables.flatMap((disposable) => disposable.lapIds)) expect(remainingLapIds.has(id), `disposable lap ${id} should be absent after cleanup`).toBe(false);
}

export async function cleanDisposable(request: APIRequestContext, disposable: DisposableImport | undefined, gameId: GameId = "fm-2023"): Promise<void> {
  if (!disposable) return;
  await cleanDisposables(request, [disposable], gameId);
}

export type DisposableStage = { type: string; minute: number; withoutLaps?: boolean };

const EVENING = Date.UTC(2027, 0, 9, 18, 0);
const sqlTime = (minute: number) => new Date(EVENING + minute * 60_000).toISOString().slice(0, 19).replace("T", " ");

/** Forza recordings carry no session type, so give each disposable recording a stage and a start time. */
export function stageDisposables(disposables: readonly DisposableImport[], stages: readonly DisposableStage[], note: string): number[] {
  const database = new Database(join(runtime.seeded.dataDir, "app.db"));
  try {
    database.exec("PRAGMA busy_timeout = 10000");
    return stages.map(({ type, minute, withoutLaps }, index) => {
      const id = disposables[index]!.sessionIds[0]!;
      database.prepare("UPDATE sessions SET session_type = ?, created_at = ?, notes = ? WHERE id = ?").run(type, sqlTime(minute), note, id);
      database.prepare("UPDATE laps SET created_at = ? WHERE session_id = ?").run(sqlTime(minute + 2), id);
      if (withoutLaps) database.prepare("DELETE FROM laps WHERE session_id = ?").run(id);
      return id;
    });
  } finally {
    database.close();
  }
}

/** Seeded recordings are stamped in import order, so move them to the times a race weekend would have. */
export function scheduleSessions(starts: readonly { sessionId: number; startedAt: Date }[]): void {
  const database = new Database(join(runtime.seeded.dataDir, "app.db"));
  try {
    database.exec("PRAGMA busy_timeout = 10000");
    for (const { sessionId, startedAt } of starts) {
      const createdAt = startedAt.toISOString().slice(0, 19).replace("T", " ");
      database.prepare("UPDATE sessions SET created_at = ? WHERE id = ?").run(createdAt, sessionId);
      database.prepare("UPDATE laps SET created_at = ? WHERE session_id = ?").run(createdAt, sessionId);
    }
  } finally {
    database.close();
  }
}

/** Opens the Sessions page in its List view, one table row per recording. */
export async function useSessionsListView(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    if (location.protocol.startsWith("http")) localStorage.setItem("raceiq:sessions-view", "list");
  });
}

export function sessionRows(page: Page) {
  // Ignore hidden mobile lap tables when expanded sessions render both layouts.
  // Restrict rows to the session body, excluding header and nested lap rows.
  return page.locator("[data-slot='table-container'] table:visible").first().locator(":scope > tbody > tr")
    .filter({ has: page.getByRole("checkbox") });
}
