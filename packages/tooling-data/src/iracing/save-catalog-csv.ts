import { savePackRepositoryFile } from "@raceiq/shared/racing/tracks/storage/pack-repository";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { csvCell, type CsvCellValue } from "../lib/csv";

/** Writes to `output`, or to the pack repository when the script got no `--output`. */
export function saveCatalogCsv(file: Parameters<typeof savePackRepositoryFile>[0], output: string | undefined, header: string, rows: readonly CsvCellValue[][]): void {
  const content = `${[header, ...rows.map((row) => row.map(csvCell).join(","))].join("\n")}\n`;
  if (!output) {
    savePackRepositoryFile(file, content);
    return;
  }
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, content, "utf-8");
}
