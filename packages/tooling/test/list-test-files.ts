const IGNORED_DIRECTORIES = new Set(["node_modules", "fixtures", "artifacts", "stories"]);

/** Test files Git tracks, plus new ones it does not ignore, as repository paths. */
export function listTestFiles(root: string): string[] {
  const result = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate", "--", "*.test.ts", "*.test.tsx", "*.spec.ts", "*.spec.tsx"], {
    cwd: root, stdout: "pipe", stderr: "pipe",
  });
  if (result.exitCode !== 0) throw new Error(`git ls-files: ${result.stderr}`);
  return result.stdout.toString().split("\0")
    .filter((file) => file && !file.split("/").some((part) => IGNORED_DIRECTORIES.has(part)))
    .sort();
}
