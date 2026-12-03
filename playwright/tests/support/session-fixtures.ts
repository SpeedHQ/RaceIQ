import { expect, type APIRequestContext, type APIResponse, type Page } from "@playwright/test";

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

export async function importDisposableLap(request: APIRequestContext, gameId: GameId, label: string, sourceLapId?: number, transformCapture?: (source: Buffer) => Buffer): Promise<DisposableImport> {
  const sessionsBefore = await sessionsFor(request, gameId);
  const available = await lapsFor(request, gameId);
  const source = sourceLapId == null
    ? available.find((lap) => lap.isValid && lap.telemetryAvailable && (lap.rawFrameCount ?? 0) > 0)
    : available.find((lap) => lap.id === sourceLapId && lap.telemetryAvailable && (lap.rawFrameCount ?? 0) > 0);
  expect(source, `${gameId} needs a valid lap with an available raw capture for disposable import`).toBeDefined();

  const exportResponse = await request.get(`/api/laps/${source!.id}/export-bin`, { timeout: 30_000 });
  expect(exportResponse.ok(), "seeded lap export for disposable import").toBe(true);
  const exported = await exportResponse.body();
  const buffer = transformCapture ? transformCapture(exported) : exported;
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
  const importResponse = result.response;
  expect(importResponse?.ok(), "disposable lap import").toBe(true);
  if (!importResponse) throw new Error("Disposable lap import did not return a response");
  const imported = (await importResponse.json()) as { laps?: { lapId: number; sessionId: number }[] };
  const lapIds = imported.laps?.map((lap) => lap.lapId) ?? [];
  expect(lapIds.length, "disposable import lap ids").toBeGreaterThan(0);

  // Other tests can import concurrently: a before/after list difference can
  // capture their sessions and overwrite the note they are searching for.
  const sessionIds = [...new Set(imported.laps!.map((lap) => lap.sessionId))];
  const beforeIds = new Set(sessionsBefore.map((session) => session.id));
  expect(sessionIds.length, "disposable import session ids").toBeGreaterThan(0);
  for (const sessionId of sessionIds) {
    expect(Number.isInteger(sessionId), "import returns a session id").toBe(true);
    expect(beforeIds.has(sessionId), "import must not reuse a preexisting session").toBe(false);
  }
  const note = `seeded-e2e-disposable-${label}-${crypto.randomUUID()}`;
  const disposable = { sessionIds, lapIds, note };
  try {
    for (const sessionId of sessionIds) {
      const noteResponse = await request.patch(`/api/sessions/${sessionId}/notes`, { data: { notes: note } });
      expect(noteResponse.ok(), `label disposable session ${sessionId}`).toBe(true);
    }
    const sessionsAfter = await sessionsFor(request, gameId);
    for (const sessionId of sessionIds) {
      expect(sessionsAfter.find((session) => session.id === sessionId)?.notes, `persisted note for disposable session ${sessionId}`).toBe(note);
    }
    await waitForDisposableSplits(request, sessionIds, gameId, true);
    return disposable;
  } catch (error) {
    // The caller cannot clean up until this helper returns its owned IDs.
    await cleanDisposable(request, disposable, gameId);
    throw error;
  }
}

export async function cleanDisposable(request: APIRequestContext, disposable: DisposableImport | undefined, gameId: GameId = "fm-2023"): Promise<void> {
  if (!disposable) return;
  await waitForDisposableSplits(request, disposable.sessionIds, gameId, false);
  const sessionsCleanup = await request.post("/api/sessions/bulk-delete", { data: { ids: disposable.sessionIds } });
  if (!sessionsCleanup.ok()) {
    const body = await sessionsCleanup.text();
    expect(sessionsCleanup.ok(), `cleanup disposable sessions: status ${sessionsCleanup.status()}, body: ${body}`).toBe(true);
  }
  const remaining = await sessionsFor(request, gameId);
  const remainingLaps = await lapsFor(request, gameId);
  for (const id of disposable.sessionIds) expect(remaining.some((session) => session.id === id), `disposable session ${id} should be absent after cleanup`).toBe(false);
  for (const id of disposable.lapIds) expect(remainingLaps.some((lap) => lap.id === id), `disposable lap ${id} should be absent after cleanup`).toBe(false);
}

export function sessionRows(page: Page) {
  // Ignore hidden mobile lap tables when expanded sessions render both layouts.
  // Restrict rows to the session body, excluding header and nested lap rows.
  return page.locator("[data-slot='table-container'] table:visible").first().locator(":scope > tbody > tr")
    .filter({ has: page.getByRole("checkbox") });
}
