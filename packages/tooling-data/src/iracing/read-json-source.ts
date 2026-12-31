import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export async function readJsonSource(source: string, userAgent: string): Promise<unknown> {
  if (/^https?:\/\//i.test(source)) {
    const response = await fetch(source, { headers: { "User-Agent": userAgent } });
    if (!response.ok) {
      throw new Error(`Could not download ${source}: ${response.status} ${response.statusText}`);
    }
    return response.json();
  }

  const sourcePath = resolve(source);
  if (!existsSync(sourcePath)) {
    throw new Error(`Seed source does not exist: ${sourcePath}`);
  }
  return JSON.parse(readFileSync(sourcePath, "utf-8"));
}
