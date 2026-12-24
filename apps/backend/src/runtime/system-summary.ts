import { arch, cpus, freemem, release, totalmem, type } from "node:os";
import { APP_VERSION } from "@raceiq/shared/platform/runtime/app-version";

export function systemSummary(): string {
  const processors = cpus();
  const cpu = processors[0]?.model.trim() || "unknown CPU";
  const memoryGb = (totalmem() / 1024 ** 3).toFixed(1);
  return `RaceIQ ${APP_VERSION} | ${type()} ${release()} ${arch()} | ${cpu} x${processors.length} | ${memoryGb} GB RAM | Bun ${Bun.version}`;
}

const MB = 1024 ** 2;

export function memorySnapshot(): string {
  const { rss, heapUsed } = process.memoryUsage();
  return `rss ${Math.round(rss / MB)} MB, heap ${Math.round(heapUsed / MB)} MB, system free ${(freemem() / 1024 ** 3).toFixed(1)} GB`;
}
