import { ConnectionPool, Sqlite3Client, type Client } from "@libsql/client/sqlite3";

type Connection = ReturnType<ConnectionPool["acquireSync"]>;

const MAX_CONNECTIONS = 20;

// FULL flushes the WAL to disk on every commit, which stalls telemetry ingest.
// WAL + NORMAL stays corruption-safe and only syncs at checkpoints.
const WRITER_PRAGMAS = ["busy_timeout = 5000", "synchronous = NORMAL", "foreign_keys = ON"];
// A checkpoint blocks its thread while it waits, so it gives up early and is tried again later.
// macOS otherwise reports a sync while the data is still in the cache of the drive.
const CHECKPOINT_PRAGMAS = ["busy_timeout = 250", "synchronous = FULL", "checkpoint_fullfsync = ON"];
const READER_PRAGMAS = ["busy_timeout = 5000", "foreign_keys = ON", "query_only = ON"];

/**
 * libSQL opens another connection whenever a call overlaps an open transaction or
 * another call. Pragmas belong to one connection, so running them once through the
 * client leaves later connections with full flushes and no busy timeout.
 */
class ConfiguredConnectionPool extends ConnectionPool {
  private readonly configured = new WeakSet<Connection>();
  private readonly pragmas: readonly string[];

  constructor(path: string, pragmas: readonly string[]) {
    super(path, {}, MAX_CONNECTIONS);
    this.pragmas = pragmas;
  }

  override acquireSync(forTransaction?: boolean): Connection {
    const connection = super.acquireSync(forTransaction);
    if (!this.configured.has(connection)) {
      try {
        for (const pragma of this.pragmas) connection.exec(`PRAGMA ${pragma}`);
      } catch (error) {
        connection.close();
        this.release(connection);
        throw error;
      }
      this.configured.add(connection);
    }
    return connection;
  }
}

function openClient(path: string, pragmas: readonly string[]): Client {
  const pool = new ConfiguredConnectionPool(path, pragmas);
  pool.release(pool.acquireSync());
  return new Sqlite3Client(pool, "number");
}

export const openWriteClient = (path: string): Client => openClient(path, WRITER_PRAGMAS);
export const openCheckpointClient = (path: string): Client => openClient(path, CHECKPOINT_PRAGMAS);
export const openReadClient = (path: string): Client => openClient(path, READER_PRAGMAS);
