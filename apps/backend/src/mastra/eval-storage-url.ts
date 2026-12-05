import { resolve } from "node:path";

export function evalStorageUrl(): string {
  return process.env.MASTRA_STORAGE_URL ?? `file:${resolve(process.env.DATA_DIR ?? "data", "mastra-model-evals.db")}`;
}
