import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parentPort } from "node:worker_threads";
import { DOUBLE, DuckDBDataChunk, DuckDBInstance, FLOAT, INTEGER, LIST, SMALLINT, VARCHAR, listValue, type DuckDBConnection, type DuckDBType, type DuckDBValue } from "@duckdb/node-api";
import type { CornerQueryReply, CornerWorkerReply, CornerWorkerRequest } from "./duckdb-protocol";
import { CORNER_PHASES, type CornerFrameColumns } from "./frames";
import { CHECK_FILES_SQL, PASS_TABLE_SQL, PASS_TOTALS_SQL, STEERING_SQL, TURNS_SQL, readPassTotals, readSteeringRow, readTurnRow, type CornerQueryLap } from "./query-sql";

const CHUNK_ROWS = 2048;

interface Column {
  readonly name: string;
  readonly sql: string;
  readonly type: DuckDBType;
  readonly value: (row: number) => DuckDBValue;
}

interface Store {
  readonly root: string;
  readonly instance: DuckDBInstance;
  readonly connection: DuckDBConnection;
}

const port = parentPort!;
let store: Store | null = null;

const sqlPath = (path: string) => path.replaceAll("\\", "/");
const sqlText = (value: string) => `'${value.replaceAll("'", "''")}'`;

function integer(name: string, value: Column["value"]): Column {
  return { name, sql: "INTEGER", type: INTEGER, value };
}

function smallint(name: string, value: Column["value"]): Column {
  return { name, sql: "SMALLINT", type: SMALLINT, value };
}

function varchar(name: string, value: Column["value"]): Column {
  return { name, sql: "VARCHAR", type: VARCHAR, value };
}

const finite = (values: Float32Array) => (row: number) => (Number.isFinite(values[row]) ? values[row]! : null);

function frameColumns({ lapId, frame, sector, corner, phase, corners, floats }: CornerFrameColumns): Column[] {
  const { t_s, dt_s, gear, ...rest } = floats;
  const float = (name: string, values: Float32Array): Column => ({ name, sql: "FLOAT", type: FLOAT, value: finite(values) });
  return [
    integer("lap_id", (row) => lapId[row]!),
    integer("frame", (row) => frame[row]!),
    float("t_s", t_s),
    float("dt_s", dt_s),
    smallint("sector", (row) => sector[row] || null),
    smallint("corner_index", (row) => corners[corner[row]!]?.index ?? null),
    varchar("corner_label", (row) => corners[corner[row]!]?.label ?? null),
    varchar("corner_phase", (row) => CORNER_PHASES[phase[row]! - 1] ?? null),
    smallint("gear", finite(gear)),
    ...Object.entries(rest).map(([name, values]) => float(name, values)),
  ];
}

function lapColumns(laps: readonly CornerQueryLap[]): Column[] {
  return [
    integer("lap_id", (row) => laps[row]!.lapId),
    integer("session_id", (row) => laps[row]!.sessionId),
    varchar("car_id", (row) => laps[row]!.carId),
    varchar("track_id", (row) => laps[row]!.trackId),
    varchar("win", (row) => laps[row]!.window),
    { name: "day", sql: "DOUBLE", type: DOUBLE, value: (row) => laps[row]!.day },
  ];
}

const tableColumns = (columns: readonly Column[]) => columns.map(({ name, sql }) => `${name} ${sql}`).join(", ");

async function appendRows(connection: DuckDBConnection, table: string, columns: readonly Column[], rows: number): Promise<void> {
  const appender = await connection.createAppender(table);
  try {
    const types = columns.map(({ type }) => type);
    for (let start = 0; start < rows; start += CHUNK_ROWS) {
      const size = Math.min(CHUNK_ROWS, rows - start);
      const chunk = DuckDBDataChunk.create(types, size);
      for (const [index, { value }] of columns.entries()) {
        chunk.setColumnValues(index, Array.from({ length: size }, (_, row) => value(start + row)));
      }
      appender.appendDataChunk(chunk);
    }
  } finally {
    appender.closeSync();
  }
}

/** DuckDB may read and write only below the store folder, and never downloads an extension. */
async function openStore(root: string): Promise<Store> {
  const instance = await DuckDBInstance.create(":memory:", {
    threads: "2",
    memory_limit: "512MB",
    autoinstall_known_extensions: "false",
    autoload_known_extensions: "false",
    temp_directory: sqlPath(join(root, "tmp")),
  });
  const connection = await instance.connect();
  await connection.run(`SET allowed_directories = [${sqlText(`${sqlPath(root)}/`)}]`);
  await connection.run("SET enable_external_access = false");
  await connection.run("SET lock_configuration = true");
  return { root, instance, connection };
}

function openedStore(): Store {
  if (!store) throw new Error("The corner store is not open");
  return store;
}

async function appendFrames({ connection }: Store, frames: CornerFrameColumns): Promise<void> {
  const columns = frameColumns(frames);
  await connection.run(`CREATE TEMP TABLE IF NOT EXISTS frames (${tableColumns(columns)})`);
  await appendRows(connection, "frames", columns, frames.rows);
}

const dropFrames = ({ connection }: Store) => connection.run("DROP TABLE IF EXISTS frames");

async function writeFrames(open: Store, path: string): Promise<void> {
  // The whole store folder may have been deleted while this worker was running.
  mkdirSync(join(open.root, "tmp"), { recursive: true });
  await open.connection.run(`COPY (SELECT * FROM frames ORDER BY lap_id, frame) TO ${sqlText(sqlPath(path))} (FORMAT parquet, COMPRESSION zstd)`);
  await dropFrames(open);
}

async function rows(connection: DuckDBConnection, sql: string, files?: readonly string[]) {
  const reader = files
    ? await connection.runAndReadAll(sql, { files: listValue(files.map(sqlPath)) }, { files: LIST(VARCHAR) })
    : await connection.runAndReadAll(sql);
  return reader.getRowObjectsJS();
}

async function unreadableFiles(connection: DuckDBConnection, files: readonly string[]): Promise<string[]> {
  const unreadable: string[] = [];
  for (const file of files) await rows(connection, CHECK_FILES_SQL, [file]).catch(() => unreadable.push(file));
  return unreadable;
}

async function analyse(connection: DuckDBConnection, files: readonly string[]): Promise<CornerQueryReply> {
  await connection.run(PASS_TABLE_SQL, { files: listValue(files.map(sqlPath)) }, { files: LIST(VARCHAR) });
  const [totals] = await rows(connection, PASS_TOTALS_SQL);
  return {
    type: "result",
    result: {
      ...readPassTotals(totals!),
      turns: (await rows(connection, TURNS_SQL)).map(readTurnRow),
      steering: (await rows(connection, STEERING_SQL, files)).map(readSteeringRow),
    },
  };
}

async function query({ connection, root }: Store, files: readonly string[], laps: readonly CornerQueryLap[]): Promise<CornerQueryReply> {
  mkdirSync(join(root, "tmp"), { recursive: true });
  const columns = lapColumns(laps);
  await connection.run(`CREATE OR REPLACE TEMP TABLE eligible (${tableColumns(columns)})`);
  await appendRows(connection, "eligible", columns, laps.length);
  try {
    return await analyse(connection, files);
  } catch (error) {
    const unreadable = await unreadableFiles(connection, files);
    if (unreadable.length === 0) throw error;
    return { type: "unreadable", files: unreadable };
  } finally {
    await connection.run("DROP TABLE IF EXISTS pass; DROP TABLE IF EXISTS eligible");
  }
}

function closeStore(): void {
  store?.connection.closeSync();
  store?.instance.closeSync();
  store = null;
}

async function handle(request: CornerWorkerRequest): Promise<CornerWorkerReply> {
  switch (request.type) {
    case "open":
      store = await openStore(request.root);
      break;
    case "append":
      await appendFrames(openedStore(), request.frames);
      break;
    case "write":
      await writeFrames(openedStore(), request.path);
      break;
    case "discard":
      await dropFrames(openedStore());
      break;
    case "query":
      return query(openedStore(), request.files, request.laps);
    case "close":
      closeStore();
      break;
  }
  return { type: "done" };
}

let queue = Promise.resolve();
port.on("message", (request: CornerWorkerRequest) => {
  queue = queue.then(async () => {
    port.postMessage(await handle(request).catch((error: unknown): CornerWorkerReply => ({ type: "error", message: error instanceof Error ? error.message : String(error) })));
  });
});
