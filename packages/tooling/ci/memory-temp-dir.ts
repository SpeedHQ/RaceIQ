import { dlopen, FFIType } from "bun:ffi";
import { appendFileSync, mkdirSync, statfsSync } from "node:fs";

const REQUIRED_BYTES = 3 * 1024 ** 3;

const freeBytes = (directory: string) => {
  const { bavail, bsize } = statfsSync(directory);
  return bavail * bsize;
};

// Runner images do not all ship a `mount` command, so this calls libc.
function mountTmpfs(directory: string): boolean {
  mkdirSync(directory, { recursive: true });
  const { symbols } = dlopen("libc.so.6", {
    mount: { args: [FFIType.cstring, FFIType.cstring, FFIType.cstring, FFIType.u64, FFIType.cstring], returns: FFIType.i32 },
  });
  const text = (value: string) => Buffer.from(`${value}\0`);
  return symbols.mount(text("tmpfs"), text(directory), text("tmpfs"), 0, text("size=4g")) === 0;
}

function memoryDirectory(): string | undefined {
  const mounted = "/mnt/raceiq-test-tmp";
  try {
    if (mountTmpfs(mounted)) return mounted;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
  }
  if (freeBytes("/dev/shm") < REQUIRED_BYTES) return undefined;
  const shared = "/dev/shm/raceiq-test-tmp";
  mkdirSync(shared, { recursive: true });
  return shared;
}

const directory = memoryDirectory();
if (directory) {
  console.log(`Test files stay in memory: ${directory} (${(freeBytes(directory) / 1024 ** 3).toFixed(1)} GiB free)`);
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `TMPDIR=${directory}\n`);
} else {
  console.log("::warning::No memory-backed directory available; integration tests use the runner disk.");
}
