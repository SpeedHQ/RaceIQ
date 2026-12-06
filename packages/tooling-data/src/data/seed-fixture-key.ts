import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { FIXTURES } from "./seed-db-options";

// Cache key for the seeded database's fixture inputs: only the recordings the seeder imports,
// read from the seeder's own FIXTURES list so the key cannot drift from what gets seeded.
const root = resolve(import.meta.dir, "../../../..");

function* files(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else yield path;
  }
}

const hash = createHash("sha256");
const directories = [...new Set(Object.values(FIXTURES).flat().map((fixture) => dirname(fixture)))].sort();
for (const directory of directories) {
  for (const path of files(resolve(root, directory))) {
    hash.update(path.slice(root.length).replaceAll("\\", "/"));
    hash.update(readFileSync(path));
  }
}
console.log(hash.digest("hex"));
