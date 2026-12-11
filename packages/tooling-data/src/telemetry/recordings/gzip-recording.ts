import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { resolve, basename } from "node:path";

// Gzips a single raw dump (.riqdump, or legacy .bin) next to itself (like
// `gzip -k` — original kept, .gz created). The raw dump stays gitignored; the
// .gz is what you commit as a test fixture.
//
// Usage:
//   bun run gzip:recording packages/test-fixtures/artifacts/sessions/fm-2023-2026-…-.riqdump

const target = process.argv[2];
if (!target) {
  console.error("Usage: bun run gzip:recording <path/to/file.riqdump>");
  process.exit(1);
}

const binPath = resolve(target);
if (!existsSync(binPath)) {
  console.error(`[err]  ${binPath} not found`);
  process.exit(1);
}
if (!binPath.endsWith(".riqdump") && !binPath.endsWith(".bin")) {
  console.error(`[err]  expected a .riqdump or .bin file, got ${binPath}`);
  process.exit(1);
}

const gzPath = `${binPath}.gz`;
if (existsSync(gzPath)) {
  console.error(`[err]  ${basename(gzPath)} already exists — delete it first if you mean to re-gzip`);
  process.exit(1);
}

const raw = readFileSync(binPath);
writeFileSync(gzPath, gzipSync(raw));
const srcKb = (raw.length / 1024).toFixed(0);
const gzKb = (statSync(gzPath).size / 1024).toFixed(0);
console.log(`[ok]   ${basename(binPath)} (${srcKb} KB) -> ${basename(gzPath)} (${gzKb} KB)`);
