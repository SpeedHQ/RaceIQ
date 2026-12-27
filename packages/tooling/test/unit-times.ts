import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const FILE_BUDGET_SECONDS = 1;
const TOTAL_BUDGET_SECONDS = 90;

/** Lists unit files over the time budget. It never fails a run, because CI machines vary. */
export function unitTimeReport(directory: string): string {
  const files = existsSync(directory) ? readdirSync(directory).filter((file) => file.endsWith(".xml")) : [];
  const seconds = new Map<string, number>();
  for (const file of files) {
    const xml = readFileSync(resolve(directory, file), "utf8");
    // A describe block is a nested suite of the same file, and its time is part of the file's time.
    for (const [, path, time] of xml.matchAll(/^ {2}<testsuite [^>]*\bfile="([^"]+)"[^>]*\btime="([\d.]+)"/gm)) {
      seconds.set(path!.replaceAll("\\", "/"), Number(time));
    }
  }
  if (seconds.size === 0) return "";
  const total = [...seconds.values()].reduce((sum, time) => sum + time, 0);
  const slow = [...seconds].filter(([, time]) => time > FILE_BUDGET_SECONDS).sort(([, a], [, b]) => b - a);
  const lines = [`Unit files took ${total.toFixed(1)} s in total${total > TOTAL_BUDGET_SECONDS ? `, over the budget of ${TOTAL_BUDGET_SECONDS} s` : ""}.`];
  if (slow.length > 0) {
    lines.push("", `Files over ${FILE_BUDGET_SECONDS} s; shrink their input or move them to test/integration:`, "", ...slow.map(([file, time]) => `- \`${file}\`: ${time.toFixed(1)} s`));
  }
  return `${lines.join("\n")}\n\n`;
}
