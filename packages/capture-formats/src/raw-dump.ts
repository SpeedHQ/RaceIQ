/** File extension for dump-mode recordings: 1:1 raw game output, processed only when replayed. */
export const RAW_DUMP_EXTENSION = ".riqdump";

/** Dump-mode recording files, including legacy `.bin` dumps and gzipped copies. */
export function isRawDumpFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith(RAW_DUMP_EXTENSION) || lower.endsWith(`${RAW_DUMP_EXTENSION}.gz`) ||
    lower.endsWith(".bin") || lower.endsWith(".bin.gz");
}
