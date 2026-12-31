import { describe, expect, test } from "bun:test";
import { client, readClient } from "@raceiq/db";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";

const OVERLAPPING_CALLS = 4;

function readPragma(source: Pick<typeof client, "execute">, name: string): Promise<number[]> {
  return Promise.all(Array.from({ length: OVERLAPPING_CALLS }, async () =>
    Number(Object.values((await source.execute(`PRAGMA ${name}`)).rows[0]!)[0])));
}

const onEveryCall = (value: number) => Array.from({ length: OVERLAPPING_CALLS }, () => value);

describe("database connection settings", () => {
  test("writes that overlap an open transaction keep the lock wait and skip a disk flush per commit", async () => {
    await withDatabaseWrite(async () => {
      const transaction = await client.transaction("write");
      try {
        expect(await readPragma(client, "busy_timeout")).toEqual(onEveryCall(5000));
        expect(await readPragma(client, "synchronous")).toEqual(onEveryCall(1));
        expect(await readPragma(client, "foreign_keys")).toEqual(onEveryCall(1));
      } finally {
        await transaction.rollback();
      }
    });
  });

  test("overlapping reads keep the lock wait and stay read-only", async () => {
    expect(await readPragma(readClient, "busy_timeout")).toEqual(onEveryCall(5000));
    expect(await readPragma(readClient, "query_only")).toEqual(onEveryCall(1));
  });
});
