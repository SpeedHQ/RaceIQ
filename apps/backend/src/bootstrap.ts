/**
 * Bootstrap entry point — catches fatal errors that occur before the
 * logger is ready and writes them to crash.log in the user data directory
 * (<repo>/data in development), falling back to the exe directory, then cwd.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { checkSpeechRuntime } from "@raceiq/voice-chat/speech-check";
import { dirname, join } from "node:path";
import { IS_COMPILED, USER_DATA_DIR } from "@raceiq/runtime-config/paths";
import { systemSummary } from "./runtime/system-summary";

function crashLog(err: unknown): void {
  const detail = err instanceof Error ? err.stack ?? err.message : String(err);
  const msg = `[${new Date().toISOString()}] FATAL (${systemSummary()}): ${detail}\n`;
  try {
    process.stderr.write(msg);
  } catch {}
  const candidates = [
    USER_DATA_DIR,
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
  if (process.argv[2] === "speech-check") {
    console.log(`Speech runtime ${await checkSpeechRuntime()} loaded`);
    process.exit(0);
  }
  await import("./index");
} catch (err) {
  crashLog(err);
  process.exit(1);
}
