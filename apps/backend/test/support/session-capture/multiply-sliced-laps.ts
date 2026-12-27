import { readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { clearCaptureManifestCache } from "@raceiq/backend-core/session-capture/source-loader";
import { client } from "@raceiq/db";
import type { RecordedCapture } from "./record-capture";

type Row = Record<string, string | number | ArrayBuffer | null>;

async function insertRow(table: string, row: Row): Promise<number> {
  const columns = Object.keys(row);
  const result = await client.execute({
    sql: `INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
    args: columns.map((column) => row[column]!),
  });
  return Number(result.lastInsertRowid);
}

async function selectRow(table: string, column: string, lapId: number): Promise<Row> {
  const { columns, rows: [row] } = await client.execute({ sql: `SELECT * FROM ${table} WHERE ${column} = ?`, args: [lapId] });
  if (!row) throw new Error(`Lap ${lapId} has no ${table} row`);
  return Object.fromEntries(columns.map((name) => [name, row[name] as Row[string]]));
}

/**
 * Give the capture's sliced laps new lap ids until there are `count` of them. Each new lap points at the recording of
 * an existing one, but every cache in the app sees a different lap.
 */
export async function multiplySlicedLaps(capture: RecordedCapture, lapIds: readonly number[], count: number): Promise<number[]> {
  const manifests = await Promise.all(capture.manifestPaths.map(async (path) => ({
    path, manifest: JSON.parse(await readFile(path, "utf8")) as { chunks: { id: string; lapId?: string }[] },
  })));
  const manifestOf = (lapId: number) => {
    const directory = dirname(capture.laps.find((lap) => lap.lapId === lapId)!.path);
    return manifests.find(({ path }) => dirname(path) === directory)!.manifest;
  };
  const created: number[] = [];
  for (let index = 0; created.length < count; index++) {
    const source = lapIds[index % lapIds.length]!;
    const { id: _id, ...lap } = await selectRow("laps", "id", source);
    const chunkId = `copy-${index}-${String(lap.capture_chunk_id)}`;
    const lapId = await insertRow("laps", { ...lap, lap_number: 10_000 + index, capture_chunk_id: chunkId });
    await insertRow("lap_slice_indexes", { ...(await selectRow("lap_slice_indexes", "lap_id", source)), lap_id: lapId });
    const manifest = manifestOf(source);
    const chunk = manifest.chunks.find((candidate) => candidate.lapId === String(source))!;
    manifest.chunks.push({ ...chunk, id: chunkId, lapId: String(lapId) });
    created.push(lapId);
  }
  for (const { path, manifest } of manifests) {
    await writeFile(path, JSON.stringify(manifest));
    clearCaptureManifestCache(path);
  }
  return created;
}
