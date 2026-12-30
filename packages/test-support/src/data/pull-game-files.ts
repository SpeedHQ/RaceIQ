import { pullGameFiles } from "./remote-fixtures";

// Runs before dependencies are installed, so this module may only use Bun and Node built-ins.

const args = process.argv.slice(2);
// Development servers also start offline, with plain maps for the files that are missing.
const optional = args.includes("--optional");
const patterns = args.filter((arg) => arg !== "--optional");

try {
  const result = await pullGameFiles(patterns, optional ? { attempts: 1 } : {});
  console.log(`Game files ready: ${result.matched} files, ${result.downloaded} downloaded.`);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (optional) console.warn(`Track maps and pictures may be missing or outdated: ${message}\nRun: bun run assets:pull`);
  else {
    console.error(`Game file pull failed: ${message}`);
    process.exit(1);
  }
}
