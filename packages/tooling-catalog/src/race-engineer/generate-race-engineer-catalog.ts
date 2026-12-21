import { writeFile } from "node:fs/promises";
import { relative } from "node:path";
import { ROOT_DIR } from "../root";
import { buildRaceEngineerArtifacts, findStaleArtifacts } from "./rendering";

const displayPath = (path: string): string => relative(ROOT_DIR, path).replaceAll("\\", "/");

if (import.meta.main) {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const artifacts = await buildRaceEngineerArtifacts();
  if (args.includes("--repeat")) {
    const repeated = await buildRaceEngineerArtifacts();
    for (const [path, content] of artifacts) {
      if (repeated.get(path) !== content) throw new Error(`Non-deterministic Race Engineer catalog artifact ${displayPath(path)}`);
    }
  }
  if (check) {
    const stale = await findStaleArtifacts(artifacts);
    if (stale.length > 0) {
      for (const path of stale) console.error(`Stale ${displayPath(path)}; run bun run race-engineer:catalog`);
      process.exit(1);
    }
    console.log("Verified Race Engineer catalog artifacts");
  } else {
    await Promise.all([...artifacts].map(([path, content]) => writeFile(path, content, "utf8")));
    console.log(`Wrote ${[...artifacts.keys()].map(displayPath).join(", ")}`);
  }
}
