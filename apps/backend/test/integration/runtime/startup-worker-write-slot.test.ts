import { afterAll, expect, spyOn, test } from "bun:test";
import type { Client, Transaction } from "@libsql/client/sqlite3";
import { eq } from "drizzle-orm";
import { client, db } from "@raceiq/db";
import { insertSession } from "@raceiq/backend-core/db/session-queries";
import { sessions } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { initServerGameAdapters } from "../../../src/games/init";
import { startStartupWorker } from "../../../src/runtime/startup-worker";

/** Statements a lap save may wait for once the starting worker holds the write slot. */
const MAX_STATEMENTS_BEFORE_SAVE = 3;

initServerGameAdapters();
let sessionId = 0;
afterAll(async () => { if (sessionId) await db.delete(sessions).where(eq(sessions.id, sessionId)).run(); });

test("a lap save goes ahead after a few statements of the starting background worker", async () => {
  sessionId = await insertSession("0", "0", "f1-2025");
  const saved = Promise.withResolvers<number>();
  let statements = 0;
  let requested = false;
  const countStatement = () => {
    statements++;
    if (requested) return;
    requested = true;
    void withDatabaseWrite(async () => { saved.resolve(statements); });
  };
  const execute = client.execute.bind(client) as Client["execute"];
  const transaction = client.transaction.bind(client) as Client["transaction"];
  const executeSpy = spyOn(client, "execute").mockImplementation(((...args: Parameters<Client["execute"]>) => { countStatement(); return execute(...args); }) as Client["execute"]);
  const transactionSpy = spyOn(client, "transaction").mockImplementation((async (...args: Parameters<Client["transaction"]>) => {
    const opened: Transaction = await transaction(...args);
    const executeInTransaction = opened.execute.bind(opened);
    opened.execute = (statement) => { countStatement(); return executeInTransaction(statement); };
    return opened;
  }) as Client["transaction"]);
  const worker = startStartupWorker(() => {}, () => {}, () => {}, () => {});
  try {
    expect(await saved.promise).toBeLessThanOrEqual(MAX_STATEMENTS_BEFORE_SAVE);
  } finally {
    await worker.stop();
    executeSpy.mockRestore();
    transactionSpy.mockRestore();
  }
}, 60_000);
