const DUCKDB_SIGNATURE_OFFSET = 8;
const DUCKDB_SIGNATURE = Buffer.from("DUCK", "ascii");

export function isDuckDBFile(bytes: Buffer): boolean {
  return (
    bytes.length >= DUCKDB_SIGNATURE_OFFSET + DUCKDB_SIGNATURE.length &&
    bytes
      .subarray(
        DUCKDB_SIGNATURE_OFFSET,
        DUCKDB_SIGNATURE_OFFSET + DUCKDB_SIGNATURE.length,
      )
      .equals(DUCKDB_SIGNATURE)
  );
}
