/**
 * Bootstrap entry point — catches fatal errors that occur before the
 * logger is ready and writes them to a crash log next to the exe
 * (or in the current directory during development).
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { IS_COMPILED } from "@raceiq/runtime-config/paths";
import { systemSummary } from "./runtime/system-summary";

function crashLog(err: unknown): void {
  const detail = err instanceof Error ? err.stack ?? err.message : String(err);
  const msg = `[${new Date().toISOString()}] FATAL (${systemSummary()}): ${detail}\n`;
  try {
    process.stderr.write(msg);
  } catch {}
  // Try %APPDATA%/RaceIQ first, fall back to exe directory, then cwd
  const candidates = [
    ...(process.env.DATA_DIR ? [process.env.DATA_DIR] : []),
    join(process.env.APPDATA ?? homedir(), "RaceIQ"),
    dirname(process.execPath),
    process.cwd(),
  ];
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "crash.log"), msg, { flag: "a" });
      break;
    } catch {}
  }
}

process.on("uncaughtException", (err) => {
  crashLog(err);
  process.exit(1);
});

process.on("unhandledRejection", (err) => {
  crashLog(err);
  process.exit(1);
});

try {
  if (IS_COMPILED) process.chdir(dirname(process.execPath));
  await import("./index");
} catch (err) {
  crashLog(err);
  process.exit(1);
}
