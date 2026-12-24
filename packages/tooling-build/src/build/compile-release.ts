export {};

const version = process.argv[2] ?? "";
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error(`Release version must match MAJOR.MINOR.PATCH: ${version || "<missing>"}`);
}

const child = Bun.spawn([
  "bun",
  "compile",
  "--root",
  ".",
  "--target=bun-windows-x64",
  "--windows-icon=assets/raceiq.ico",
  "--windows-title=RaceIQ",
  "--windows-publisher=SpeedHQ",
  "--windows-description=RaceIQ",
  `--windows-version=${version}`,
  "--external",
  "@duckdb/node-bindings-*",
  "--define",
  'process.env.NODE_ENV="production"',
  "--define",
  'process.env.RACEIQ_RELEASE_BUILD="1"',
  "apps/backend/src/bootstrap.ts",
  "packages/experiments/lap-issues-worker.ts",
  "apps/backend/src/runtime/startup-worker-entry.ts",
  "apps/backend/src/live-worker/entry.ts",
  "apps/backend/src/radio-worker/entry.ts",
  "packages/capture-splitting/src/worker.ts",
  "packages/capture-formats/src/session/source-writer-worker.ts",
  "apps/backend/src/session-capture/live-worker-entry.ts",
  "apps/backend/src/driver-profile/lap-worker-entry.ts",
  "packages/lap-replay/server/scene-worker.ts",
  "packages/lap-replay/server/scene-engine/decode-worker.ts",
  "packages/backend-core/session-capture/lmu-opponent-index-worker.ts",
  "packages/game-lmu/src/duckdb-worker.ts",
  "packages/voice-chat/server/recognition-worker.ts",
  // The speech runtime is downloaded on demand and loaded from the data directory.
  "--external",
  "sherpa-onnx-node",
  "--compile-autoload-package-json",
  "--outfile",
  "dist/raceiq.exe",
], {
  cwd: process.cwd(),
  env: { ...process.env, NODE_ENV: "production" },
  stdout: "inherit",
  stderr: "inherit",
});
const exitCode = await child.exited;
if (exitCode !== 0) throw new Error(`Release server compile failed with exit code ${exitCode}`);
