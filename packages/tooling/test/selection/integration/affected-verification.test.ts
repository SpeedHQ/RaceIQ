import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { selectableProjects } from "@raceiq/tooling/ci/e2e-project-inventory";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

const root = resolve(import.meta.dir, "../../../../..");
const selector = resolve(root, "packages/tooling/ci/affected-verification.ts");
const queryInventory = {
  tasks: [
    ...Object.keys(JSON.parse(readFileSync(resolve(root, "apps/e2e/turbo.json"), "utf8")).tasks as object)
      .map((task) => `raceiq-e2e#${task}`),
    ...["tracks-catalogue", "cars-catalogue", "lap-replay", "sessions-page", "session-analyse", "settings", "setups", "overlays", "race-strategy", "game-lmu"].map((owner) => `@raceiq/${owner}#${owner === "game-lmu" ? "e2e:impact" : "test:e2e"}`),
    "@raceiq/backend#bench:replay",
  ].map((taskId) => ({ taskId, directory: ".", inputs: { "packages/tooling/i18n/check-message-keys.ts": "hash" }, dependencies: [] })),
};

function run(...args: string[]) {
  return Bun.spawnSync(["bun", selector, ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
}

function runWithQuery(output: string, {
  args = ["--mode", "affected", "--base", "base", "--head", "head"],
  fail = false,
  shallow = false,
  checkout = "b",
  inventory = JSON.stringify(queryInventory),
} = {}) {
  const directory = mkdtempSync(resolve(tmpdir(), "raceiq-selector-query-"));
  try {
    const preload = resolve(directory, "commands.js");
    const git = {
      "rev-parse --is-shallow-repository": [`${shallow}\n`],
      "rev-parse --verify HEAD": [`${checkout}\n`],
      "rev-parse --verify --end-of-options not-a-ref^{commit}": ["", "invalid ref\n", 1],
      "rev-parse --verify --end-of-options base^{commit}": ["a\n"],
      "rev-parse --verify --end-of-options head^{commit}": ["b\n"],
      "rev-parse --verify --end-of-options HEAD^{commit}": ["b\n"],
      "merge-base --all a b": ["a\n"],
      "status --porcelain --untracked-files=no": [""],
      "diff --name-status --no-renames -z a b": ["M\0packages/tooling/i18n/check-message-keys.ts\0"],
    };
    // Stub only external command responses, without relying on executable shell scripts.
    writeFileSync(preload, `
const git = ${JSON.stringify(git)};
const spawnSync = Bun.spawnSync.bind(Bun);
Bun.spawnSync = (args, options) => {
  const reply = (stdout, stderr = "", exitCode = 0) => ({
    stdout: Buffer.from(stdout), stderr: Buffer.from(stderr), exitCode,
  });
  if (args[0] === "git") {
    const response = git[args.slice(1).join(" ")];
    if (response) return reply(...response);
  } else if (args[0] === "bunx") {
    if (args[3] === "run" && args.includes("--dry=json")) return reply(${JSON.stringify(inventory)});
    if (args[3] === "query" && args[4] === "affected") return reply(...${JSON.stringify(fail ? ["", "injected query failure\n", 1] : [output])});
  } else {
    return spawnSync(args, options);
  }
  throw new Error("Unexpected fixture command: " + args.join(" "));
};
`);
    return Bun.spawnSync([process.execPath, "--preload", preload, selector, ...args], {
      cwd: root,
      env: { ...Bun.env, GITHUB_OUTPUT: "" },
      stdout: "pipe",
      stderr: "pipe",
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("affected verification selector", () => {
  test("full mode preserves the browser and visual inventory", () => {
    const process = run("--mode", "full");
    expect(process.exitCode).toBe(0);
    const selection = JSON.parse(process.stdout.toString());
    expect(selection.mode).toBe("full");
    const names = selection.browserMatrix.map((row: { name: string }) => row.name);
    expect(new Set(names).size).toBe(names.length);
    const features = selection.browserMatrix.flatMap((row: { units: { projects: string[] }[] }) => row.units.flatMap((unit) => unit.projects));
    expect([...new Set(features)].sort()).toEqual(selectableProjects.filter((name) => name !== "lap-replay-webgpu").sort());
    expect(selection.seedDatabase).toBe(true);
    expect(selection.nativeWebgpu).toBe(true);
    expect(selection.responsive).toBe(true);
    expect(selection.storybook).toBe(true);
    expect(selection.benchmark).toBe(true);
    const nonPr = JSON.parse(run("--mode", "full", "--scope", "non-pr").stdout.toString());
    expect(nonPr.benchmark).toBe(false);
    expect(nonPr.expected.test).toBe(true);
    expect(nonPr.expected["seed-database"]).toBe(true);
    expect(nonPr.browserMatrix).toEqual(selection.browserMatrix);
    expect([nonPr.nativeWebgpu, nonPr.responsive, nonPr.storybook]).toEqual([false, false, false]);
    const { jobs } = Bun.YAML.parse(readFileSync(resolve(root, ".github/workflows/build-test.yml"), "utf8")) as { jobs: Record<string, unknown> };
    expect(Object.keys(nonPr.expected).sort()).toEqual(Object.keys(jobs).filter((job) => !["plan", "ci-result", "main-failure-issue"].includes(job)).sort());
    const pr = JSON.parse(run("--mode", "full", "--scope", "pr").stdout.toString());
    expect(pr.expected["seed-database"]).toBe(true);
    expect(pr.nativeWebgpu).toBe(false);
    expect(pr.browserMatrix.length).toBeGreaterThan(0);
  });

  test("split features together run every spec file exactly once", () => {
    const { browserMatrix } = JSON.parse(run("--mode", "full", "--scope", "pr").stdout.toString()) as {
      browserMatrix: { units: { feature: string; part: number; parts: number; files: string[] }[] }[];
    };
    const units = browserMatrix.flatMap((row) => row.units);
    for (const feature of ["race-strategy", "lap-replay"]) {
      const parts = units.filter((unit) => unit.feature === feature).sort((a, b) => a.part - b.part);
      expect(parts.length, feature).toBeGreaterThan(1);
      expect(parts.map((unit) => [unit.part, unit.parts])).toEqual(parts.map((_, index) => [index + 1, parts.length]));
      const specs = [...new Bun.Glob(`packages/${feature}/test/e2e/**/*.spec.ts`).scanSync({ cwd: root })]
        .map((path) => path.replaceAll("\\", "/"))
        .filter((path) => !/spectate-(?:native-camera|transition)\.spec\.ts$/.test(path));
      expect(parts.flatMap(({ files }) => files).sort()).toEqual(specs.sort());
    }
    expect(units.filter((unit) => unit.parts === 1).flatMap(({ files }) => files)).toEqual([]);
  });

  test("missing and invalid ranges fall back to full with diagnostics", () => {
    for (const [args, reason] of [
      [["--mode", "affected"], "affected mode requires both refs"],
      [["--mode", "affected", "--base", "not-a-ref", "--head", "HEAD"], "invalid ref"],
      [["--mode", "affected", "--base", "HEAD", "--head", "HEAD"], "equal refs"],
    ] as const) {
      const process = runWithQuery("", { args: [...args] });
      expect(process.exitCode).toBe(0);
      expect(JSON.parse(process.stdout.toString()).mode).toBe("full");
      expect(process.stderr.toString()).toContain(`${reason}; selecting full inventory`);
    }
  });

  test("shallow repositories fall back to full with a diagnostic", () => {
    const process = runWithQuery("", { shallow: true });
    expect(process.exitCode).toBe(0);
    expect(JSON.parse(process.stdout.toString()).mode).toBe("full");
    expect(process.stderr.toString()).toContain("shallow repository; selecting full inventory");
  });

  test("explicitly empty refs fall back to the full inventory", () => {
    const fullSelection = JSON.parse(run("--mode", "full").stdout.toString());
    for (const args of [
      ["--mode", "affected", "--base", "", "--head", "HEAD"],
      ["--mode", "affected", "--base", "HEAD", "--head", ""],
    ]) {
      const process = runWithQuery("", { args });
      expect(process.exitCode).toBe(0);
      const selection = JSON.parse(process.stdout.toString());
      expect(selection.mode).toBe("full");
      expect(selection.browserMatrix).toEqual(fullSelection.browserMatrix);
      expect(selection.seedDatabase).toBe(fullSelection.seedDatabase);
      expect(selection.nativeWebgpu).toBe(fullSelection.nativeWebgpu);
      expect(selection.responsive).toBe(fullSelection.responsive);
      expect(selection.storybook).toBe(fullSelection.storybook);
      expect(process.stderr.toString()).toContain("affected mode requires both refs; selecting full inventory");
    }
  });

  test("a failed Turbo query falls back to full instead of reporting no work", () => {
    const process = runWithQuery("", { fail: true });
    expect(process.exitCode).toBe(0);
    expect(JSON.parse(process.stdout.toString()).mode).toBe("full");
    expect(process.stderr.toString()).toContain("injected query failure");
  });

  test("malformed output and unknown impact ownership fall back to full", () => {
    const taskId = "@raceiq/not-a-workspace#e2e:impact";
    const unexpectedTask = { ...queryInventory.tasks[0]!, taskId, command: "echo unexpected" };
    const inventoryWithUnexpectedOwner = JSON.stringify({ tasks: [...queryInventory.tasks, unexpectedTask] });
    for (const [output, reason, inventory] of [
      ["not json", "JSON Parse error"],
      [JSON.stringify({ data: { affectedTasks: { length: 1, items: [] } } }), "malformed Turbo query response"],
      [JSON.stringify({ data: { affectedTasks: { length: 1, items: [
        { name: "e2e:impact", fullName: taskId, package: { name: "@raceiq/not-a-workspace" } },
      ] } } }), `unknown impact task owner: ${taskId}`, inventoryWithUnexpectedOwner],
    ] as const) {
      const process = runWithQuery(output, { inventory });
      expect(process.exitCode).toBe(0);
      expect(JSON.parse(process.stdout.toString()).mode).toBe("full");
      expect(process.stderr.toString()).toContain(reason);
      expect(process.stderr.toString()).toContain("selecting full inventory");
    }
  }, 30_000);

  test("a head differing from the checkout selects full", () => {
    const result = runWithQuery("", { checkout: "c" });
    expect(JSON.parse(result.stdout.toString()).mode).toBe("full");
    expect(result.stderr.toString()).toContain("verification head does not match checkout");
  });

  test("a valid but incomplete query cannot pass as unaffected", () => {
    const result = runWithQuery(JSON.stringify({ data: { affectedTasks: { length: 0, items: [] } } }));
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString()).mode).toBe("full");
    expect(result.stderr.toString()).toContain("Turbo omitted an affected input consumer");
  });

  describe("real Turbo selection", () => {
    let fixture = "";
    let base = "";
    const scenario = (name: string, body: () => void) => test(name, body, 60_000);
    const command = (args: string[], cwd = fixture) => {
      const result = Bun.spawnSync(args, {
        cwd, stdout: "pipe", stderr: "pipe",
        env: { ...Bun.env, GITHUB_OUTPUT: resolve(fixture, ".git/verification-output") },
      });
      if (result.exitCode !== 0) throw new Error(`${args.join(" ")}: ${result.stderr.toString()}`);
      return result.stdout.toString().trim();
    };
    const git = (...args: string[]) => command(["git", ...args]);
    const snapshot = (parent?: string) => {
      const tree = git("write-tree");
      const content = `tree ${tree}\n${parent ? `parent ${parent}\n` : ""}author Fixture <fixture@example.com> 1700000000 +0000\ncommitter Fixture <fixture@example.com> 1700000000 +0000\n\nfixture\n`;
      const result = Bun.spawnSync(["git", "hash-object", "-t", "commit", "-w", "--stdin"], {
        cwd: fixture, stdin: Buffer.from(content), stdout: "pipe", stderr: "pipe",
      });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    const selectChanges = (mutate: () => void, restore: () => void, extraArgs: string[] = [], mode = "affected") => {
      git("read-tree", base);
      mutate();
      git("add", "-A");
      const head = snapshot(base);
      git("update-ref", "refs/heads/main", head);
      try {
        return JSON.parse(command([process.execPath, resolve(fixture, "packages/tooling/ci/affected-verification.ts"), "--mode", mode, "--base", base, "--head", head, ...extraArgs]));
      } finally {
        restore();
      }
    };
    const select = (path: string) => {
      const target = resolve(fixture, path);
      const original = readFileSync(target);
      return selectChanges(
        () => writeFileSync(target, Buffer.concat([original, Buffer.from("\n")])),
        () => writeFileSync(target, original),
      );
    };
    const projects = (selection: { browserMatrix: { units: { projects: string[] }[] }[] }) =>
      new Set(selection.browserMatrix.flatMap((row) => row.units.flatMap((unit) => unit.projects)));
    const assertAffected = (selection: { mode: string; reason: string }) => expect(selection.mode, selection.reason).toBe("affected");

    beforeAll(() => {
      fixture = mkdtempSync(resolve(tmpdir(), "raceiq-impact-real-"));
      // Preserve the real workspace graph and task configuration without hashing unrelated source files.
      const fixtureFiles = [
        ".gitignore",
        ".github/workflows/build-test.yml",
        ".github/workflows/seed-database.yml",
        "UNRELEASED.md",
        "README.md",
        ".fallowrc.json",
        "docs/mockups/home-dashboard.html",
        ".agents/skills/update-release-notes/SKILL.md",
        "lefthook.yml",
        "apps/client/index.html",
        "apps/client/src/main.tsx",
        "apps/client/src/components/home/HomePageView.tsx",
        "packages/setups/ui/tunes/ExperimentWorkspace.tsx",
        "packages/setups/ui/tunes/AddBaseModal.tsx",
        "packages/settings/ui/security/AccessSection.tsx",
        "packages/sessions-page/ui/SessionCleanupDialog.tsx",
        "packages/live-engineer/ui/audio/RadioAudio.tsx",
        "packages/race-strategy/ui/index.ts",
        "packages/tracks-catalogue/ui/index.ts",
        "apps/client/src/components/lmu/LMULiveDashboard.tsx",
        "packages/assistant-ui/ui/ai-chat/ChatPanel.tsx",
        "packages/lap-replay/ui/index.ts",
        "apps/client/src/components/logbook/CarsLogbook.tsx",
        "apps/client/src/components/comparison/CompareOverview.tsx",
        "apps/client/src/routes/$gameid/tracks.tsx",
        "packages/setups/ui/tunes/experiment/ExperimentList.tsx",
        "packages/client-ui/src/table.tsx",
        "apps/client/src/routes/index.tsx",
        "apps/client/src/routes/fm23/index.tsx",
        "apps/client/src/routes/$gameid/experiments.$experimentId.tsx",
        "apps/client/src/routes/$gameid/cars.tsx",
        "apps/client/src/routes/$gameid/tracks.index.tsx",
        "packages/cars-catalogue/test/e2e/lmu-cars.spec.ts",
        "packages/cars-catalogue/server/car-routes.ts",
        "packages/tracks-catalogue/server/catalog-routes.ts",
        "packages/db/discovered-cars.ts",
        "packages/backend-core/db/lap-read-queries.ts",
        "packages/db/schema.ts",
        "packages/backend-core/db/track-queries.ts",
        "packages/backend-core/session-capture/frame-time.ts",
        "packages/backend-core/telemetry/replay.ts",
        "packages/game-ac-evo/src/game-parser.ts",
        "packages/capture-formats/src/session/framing.ts",
        "packages/game-f1-2025/test/recording/f1-2025-recording.test.ts",
        "apps/backend/test/benchmarks/replay-process-bench.ts",
        "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz",
        "packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z/fixture.json",
        "packages/backend-core/session-capture/direct-recorder.ts",
        "apps/backend/test/integration/session-capture/direct-recorder.test.ts",
        "packages/game-lmu/test/e2e/browser/settings/lmu-recording-policy.spec.ts",
        "packages/settings/test/e2e/storage.spec.ts",
        "apps/e2e/tests/seeded/live/channels.spec.ts",
        "packages/cars-catalogue/test/e2e/lmu-cars.spec.ts",
        "apps/client/src/components/driver/DriverProfileView.tsx",
        "packages/overlays/ui/live-track/LiveTrackMap.tsx",
        "apps/client/src/components/README.md",
        "apps/backend/src/routes/dev/index.ts",
        "packages/tooling/ci/e2e-project-inventory.ts",
        "packages/tooling/ci/e2e-runner-plan.ts",
        "packages/tooling/ci/e2e-spec-timings.json",
        "packages/race-strategy/test/e2e/dialog.spec.ts",
        "bun.lock",
        "packages/tooling/ci/affected-verification.ts",
        "apps/e2e/config/projects.ts",
        "packages/e2e-support/src/config/runtime.ts",
        "packages/tracks-catalogue/ui/track/TrackCard.tsx",
        "packages/tracks-catalogue/test/e2e/tracks.spec.ts",
        "packages/lap-replay/test/e2e/compare/spectate-transition.spec.ts",
        "apps/e2e/tests/tunes/fm23.spec.ts",
        "apps/e2e/ui-screenshots/responsive.spec.ts",
        "packages/tooling/i18n/check-message-keys.ts",
        "packages/shared/racing/tracks/track-info.ts",
        "apps/desktop/src-tauri/Cargo.toml",
        "apps/client/.storybook/main.ts",
        "apps/e2e/tests/setup/seeded-startup.spec.ts",
        "docs/adr/0016-task-level-affected-verification.md",
        "apps/e2e/tests/fresh-install/fresh-install.spec.ts",
        "packages/session-analyse/ui/OverviewView.tsx",
        "packages/session-analyse/server/review-laps.ts",
        "packages/session-analyse/test/e2e/group-review.spec.ts",
        "packages/client-platform/src/hooks/laps.ts",
        "apps/client/src/components/analyse/LapAnalyse.tsx",
      ];
    const files = command([
      "git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--",
      ...fixtureFiles, ":(glob)**/package.json", ":(glob)**/turbo.json", ":(exclude).claude",
    ], root);
    for (const path of files.split("\0").filter(Boolean)) {
      const source = resolve(root, path);
      let stat;
      try { stat = lstatSync(source); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (!stat.isFile() && !stat.isSymbolicLink()) continue;
      const destination = resolve(fixture, path);
      mkdirSync(dirname(destination), { recursive: true });
      if (stat.isSymbolicLink()) symlinkSync(readlinkSync(source), destination);
      // Ownership checks need artifact paths and changed hashes, not large session payloads.
      else if (path.endsWith(".bin.gz")) writeFileSync(destination, Buffer.from([0]));
      // Windows checkouts may use CRLF; lockfile scenarios match multi-line LF text.
      else if (path === "bun.lock") writeFileSync(destination, readFileSync(source, "utf8").replaceAll("\r\n", "\n"));
      else copyFileSync(source, destination);
    }
      symlinkSync(resolve(root, "node_modules"), resolve(fixture, "node_modules"), "junction");
      git("init", "-b", "main");
      git("config", "core.autocrlf", "false");
      git("add", ".");
      base = snapshot();
    }, 60_000);

    afterAll(() => rmSync(fixture, { recursive: true, force: true }));

    scenario("feature UI change selects its owner, and a shared contract change its consumers", () => {
      const feature = select("packages/tracks-catalogue/ui/track/TrackCard.tsx");
      assertAffected(feature);
      expect(projects(feature).has("tracks-catalogue")).toBe(true);
      // The setup pages and the car pages show parts of the track catalogue.
      expect(projects(feature).has("setups")).toBe(true);
      expect(projects(feature).has("cars-catalogue")).toBe(true);
      expect(projects(feature).has("sessions-page")).toBe(false);
      expect(projects(feature).has("settings")).toBe(false);
      const contract = select("packages/shared/racing/tracks/track-info.ts");
      assertAffected(contract);
      expect(projects(contract).has("tracks-catalogue")).toBe(true);
      expect(projects(contract).has("setups")).toBe(true);
    });

    scenario("docs and policy notes run only the test check", () => {
      const docs = select("docs/adr/0016-task-level-affected-verification.md");
      assertAffected(docs);
      expect(docs.browserMatrix).toHaveLength(0);
      expect(docs.seedDatabase || docs.nativeWebgpu || docs.responsive || docs.storybook || docs.build || docs.desktop).toBe(false);
      expect(docs.expected.test).toBe(true);
      expect(docs.expected["seed-database"]).toBe(false);
      expect(docs.expected.smoke).toBe(false);
    });

    const editLockfile = (lockEdit: (lock: string, version: string) => string, manifest = true) => {
      const lockPath = resolve(fixture, "bun.lock");
      const manifestPath = resolve(fixture, "packages/capture-formats/package.json");
      const [lock, pkg] = [readFileSync(lockPath, "utf8"), readFileSync(manifestPath, "utf8")];
      const version = lock.match(/"zod": \["zod@([^"]+)"/)?.[1];
      if (!version) throw new Error("fixture lockfile missing zod");
      return selectChanges(() => {
        writeFileSync(lockPath, lockEdit(lock, version));
        if (manifest) writeFileSync(manifestPath, pkg.replace('"dependencies": {', `"dependencies": {\n    "zod": "^${version}",`));
      }, () => {
        writeFileSync(lockPath, lock);
        writeFileSync(manifestPath, pkg);
      });
    };
    const addCaptureFormatsZod = (lock: string, version: string) =>
      lock.replace('"name": "@raceiq/capture-formats",\n      "dependencies": {', `"name": "@raceiq/capture-formats",\n      "dependencies": {\n        "zod": "^${version}",`);

    scenario("a lockfile edit matching a changed manifest selects what the manifest edit alone selects", () => {
      const withLockfile = editLockfile(addCaptureFormatsZod);
      assertAffected(withLockfile);
      const manifestOnly = editLockfile((lock) => lock);
      // Desktop packaging hashes bun.lock directly, so only the desktop job may differ.
      const browserWork = ({ browserMatrix, responsive, storybook, build }: Record<string, unknown>) => ({ browserMatrix, responsive, storybook, build });
      expect(browserWork(withLockfile)).toEqual(browserWork(manifestOnly));
      expect(withLockfile.desktop).toBe(true);
    });

    scenario("test and typecheck script edits do not select desktop verification", () => {
      const manifestPath = resolve(fixture, "packages/capture-formats/package.json");
      const original = readFileSync(manifestPath, "utf8");
      const cases: [Record<string, string>, boolean][] = [
        [{ test: "bun test", "test:unit": "bun test", typecheck: "tsc" }, false],
        [{ build: "bun build" }, true],
      ];
      for (const [scripts, desktop] of cases) {
        const manifest = JSON.parse(original);
        manifest.scripts = { ...manifest.scripts, ...scripts };
        const selected = selectChanges(
          () => writeFileSync(manifestPath, JSON.stringify(manifest, null, 2)),
          () => writeFileSync(manifestPath, original),
        );
        expect(selected.desktop).toBe(desktop);
      }
    });

    scenario("full runs keep desktop jobs only when the compared range changes desktop inputs", () => {
      const fullWith = (path: string) => {
        const target = resolve(fixture, path);
        const original = readFileSync(target);
        return selectChanges(
          () => writeFileSync(target, Buffer.concat([original, Buffer.from("\n")])),
          () => writeFileSync(target, original),
          [],
          "full",
        );
      };
      const unrelated = fullWith("packages/client-ui/src/table.tsx");
      expect(unrelated.mode).toBe("full");
      expect(unrelated.build).toBe(true);
      expect(unrelated.desktop).toBe(false);
      expect(unrelated.expected["macos-desktop"]).toBe(false);
      expect(fullWith("apps/desktop/src-tauri/Cargo.toml").desktop).toBe(true);
      const withBase = (...args: string[]) => JSON.parse(command([process.execPath, resolve(fixture, "packages/tooling/ci/affected-verification.ts"), "--mode", "full", ...args]));
      expect(withBase().desktop).toBe(true);
      expect(withBase("--base", "0".repeat(40)).desktop).toBe(true);
      expect(withBase("--base", "1".repeat(40)).desktop).toBe(true);
    });

    scenario("lockfile edits a manifest does not explain select the full inventory", () => {
      expect(editLockfile(addCaptureFormatsZod, false).reason).toBe("verification contract changed: bun.lock");
      const resolved = editLockfile((lock, version) => addCaptureFormatsZod(lock, version).replace(
        `"zod": ["zod@${version}", "", {}, "sha512-`,
        `"zod": ["zod@${version}", "", {}, "sha512-X`,
      ));
      expect(resolved.reason).toBe("verification contract changed: bun.lock");
    });

    const editDesktopLockfile = (pattern: RegExp) => {
      const lockPath = resolve(fixture, "bun.lock");
      const manifestPath = resolve(fixture, "apps/desktop/package.json");
      const [lock, pkg] = [readFileSync(lockPath, "utf8"), readFileSync(manifestPath, "utf8")];
      const edited = lock.replace(pattern, "$1X");
      expect(edited).not.toBe(lock);
      return selectChanges(() => {
        writeFileSync(lockPath, edited);
        writeFileSync(manifestPath, `${pkg}\n`);
      }, () => {
        writeFileSync(lockPath, lock);
        writeFileSync(manifestPath, pkg);
      });
    };

    scenario("an upgrade installed only for workspaces whose manifests changed stays affected", () => {
      assertAffected(editDesktopLockfile(/("@tauri-apps\/cli": \["@tauri-apps\/cli@[^"]+", [^\n]*?"sha512-)/));
    });

    scenario("an upgrade of a package other workspaces also install selects the full inventory", () => {
      expect(editDesktopLockfile(/("detect-libc": \["detect-libc@[^"]+", "", \{\}, "sha512-)/).reason)
        .toBe("verification contract changed: bun.lock");
    });

    const addGithubFile = (path: string) => {
      const target = resolve(fixture, path);
      return selectChanges(() => {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, "name: fixture\n");
      }, () => rmSync(target));
    };

    scenario(".github files outside the verification workflows do not select the full inventory", () => {
      assertAffected(addGithubFile(".github/pull_request_template.md"));
      assertAffected(addGithubFile(".github/workflows/cla-notice.yml"));
    });

    scenario("verification workflow edits select the full inventory", () => {
      for (const path of [".github/workflows/build-test.yml", ".github/workflows/seed-database.yml"]) {
        expect(select(path).reason).toBe(`verification contract changed: ${path}`);
      }
    });

    scenario("documents that no task reads select nothing, and other unowned files select everything", () => {
      for (const path of ["README.md", ".fallowrc.json", "docs/mockups/home-dashboard.html", ".agents/skills/update-release-notes/SKILL.md"]) {
        const selection = select(path);
        assertAffected(selection);
        expect(selection.browserMatrix, path).toHaveLength(0);
        expect(selection.build, path).toBe(false);
      }
      expect(select("lefthook.yml").reason).toBe("no verification task covers changed input: lefthook.yml");
    });

    scenario("a package markdown edit does not select browser or build work", () => {
      const markdown = select("apps/client/src/components/README.md");
      assertAffected(markdown);
      expect(markdown.browserMatrix).toHaveLength(0);
      expect(markdown.build).toBe(false);
    });

    const units = (selection: { browserMatrix: { units: object[] }[] }) => selection.browserMatrix.flatMap((row) => row.units);

    scenario("an area spec edit selects only that area on one runner", () => {
      const area = select("apps/e2e/tests/seeded/live/channels.spec.ts");
      assertAffected(area);
      expect([...projects(area)]).toEqual(["seeded-live"]);
      expect(area.browserMatrix).toEqual([expect.objectContaining({ name: "runner-1", label: "seeded-live", seed: true })]);
      expect(units(area)).toEqual([expect.objectContaining({ feature: "seeded-live", serverSet: "seeded", part: 1, parts: 1, files: [] })]);
      expect(area.build).toBe(true);
      expect(area.expected.build).toBe(true);
      expect(area.expected.smoke).toBe(true);
    });

    scenario("a small feature project selects one runner", () => {
      const cars = select("packages/cars-catalogue/test/e2e/lmu-cars.spec.ts");
      assertAffected(cars);
      expect(cars.browserMatrix).toHaveLength(1);
      expect([...projects(cars)]).toEqual(["cars-catalogue"]);
    });

    scenario("area-owned client and backend sources select their area, not peers", () => {
      const driver = projects(select("apps/client/src/components/driver/DriverProfileView.tsx"));
      expect(driver.has("seeded-home")).toBe(true);
      for (const peer of ["seeded-analyse", "seeded-live", "seeded-experiments", "tunes", "fresh-install", "tracks-catalogue", "lap-replay"]) {
        expect(driver.has(peer), peer).toBe(false);
      }
      const live = projects(select("packages/overlays/ui/live-track/LiveTrackMap.tsx"));
      expect(live.has("seeded-live")).toBe(true);
      expect(live.has("seeded-home")).toBe(false);
      const dev = projects(select("apps/backend/src/routes/dev/index.ts"));
      expect(dev.has("seeded-live")).toBe(true);
      expect(dev.has("seeded-analyse")).toBe(false);
    });

    scenario("the package graph alone selects session-analyse", () => {
      for (const path of [
        "packages/session-analyse/ui/OverviewView.tsx",
        "packages/session-analyse/server/review-laps.ts",
        "packages/session-analyse/test/e2e/group-review.spec.ts",
        "packages/client-platform/src/hooks/laps.ts",
        "packages/client-ui/src/table.tsx",
      ]) {
        const selection = select(path);
        assertAffected(selection);
        expect(projects(selection).has("session-analyse"), path).toBe(true);
      }
      for (const path of [
        "packages/setups/ui/tunes/ExperimentWorkspace.tsx",
        "apps/client/src/components/driver/DriverProfileView.tsx",
        "apps/client/src/components/analyse/LapAnalyse.tsx",
      ]) {
        const selection = select(path);
        assertAffected(selection);
        expect(projects(selection).has("session-analyse"), path).toBe(false);
      }
    });

    scenario("a lap replay component does not select the race strategy specs", () => {
      const selection = select("packages/lap-replay/ui/index.ts");
      assertAffected(selection);
      expect(projects(selection).has("race-strategy")).toBe(false);
    });

    scenario("a feature's own files, its app pages and the packages it shows select its specs", () => {
      for (const [path, features] of [
        ["packages/setups/ui/tunes/AddBaseModal.tsx", ["setups", "tunes", "seeded-experiments"]],
        ["packages/settings/ui/security/AccessSection.tsx", ["settings"]],
        ["packages/sessions-page/ui/SessionCleanupDialog.tsx", ["sessions-page", "settings", "seeded-home"]],
        ["packages/live-engineer/ui/audio/RadioAudio.tsx", ["settings", "seeded-live", "fresh-install"]],
        ["packages/race-strategy/ui/index.ts", ["race-strategy", "overlays", "seeded-live"]],
        ["packages/tracks-catalogue/ui/index.ts", ["tracks-catalogue", "cars-catalogue", "seeded-routes"]],
        ["packages/overlays/ui/live-track/LiveTrackMap.tsx", ["overlays", "seeded-live"]],
        ["apps/client/src/components/lmu/LMULiveDashboard.tsx", ["race-strategy", "seeded-live"]],
        ["packages/assistant-ui/ui/ai-chat/ChatPanel.tsx", ["race-strategy", "setups", "lap-replay"]],
        ["packages/lap-replay/ui/index.ts", ["lap-replay"]],
        ["apps/client/src/components/logbook/CarsLogbook.tsx", ["cars-catalogue"]],
        ["apps/client/src/components/comparison/CompareOverview.tsx", ["lap-replay"]],
        ["apps/client/src/routes/$gameid/tracks.tsx", ["tracks-catalogue"]],
      ] as const) {
        const selection = select(path);
        assertAffected(selection);
        for (const feature of features) expect(projects(selection).has(feature), `${path}: ${feature}`).toBe(true);
      }
    });

    scenario("shared UI sources still select every UI project and the full fan-out", () => {
      const shared = select("packages/client-ui/src/table.tsx");
      assertAffected(shared);
      for (const project of selectableProjects.filter((name) => name !== "lap-replay-webgpu")) {
        expect(projects(shared).has(project), project).toBe(true);
      }
      expect(shared.nativeWebgpu).toBe(true);
    });

    scenario("a feature that fits in one part keeps its plain name and runs the whole project", () => {
      const planned = JSON.parse(command([process.execPath, resolve(fixture, "packages/tooling/ci/affected-verification.ts"), "--mode", "full"]));
      expect(units(planned).filter((unit) => (unit as { feature: string }).feature === "race-strategy"))
        .toEqual([expect.objectContaining({ part: 1, parts: 1, files: [] })]);
    });

    scenario("local mode selects dirty and untracked edits and hashes them", () => {
      git("read-tree", base);
      git("update-ref", "refs/heads/main", base);
      git("symbolic-ref", "HEAD", "refs/heads/main");
      const modified = resolve(fixture, "apps/client/src/components/driver/DriverProfileView.tsx");
      const created = resolve(fixture, "apps/e2e/tests/seeded/live/zz-local.spec.ts");
      const original = readFileSync(modified);
      const local = () => JSON.parse(command([process.execPath, resolve(fixture, "packages/tooling/ci/affected-verification.ts"), "--mode", "local", "--base", base]));
      const hashes = (selection: { projects: { project: string; hash: string }[] }) => Object.fromEntries(selection.projects.map((entry) => [entry.project, entry.hash]));
      try {
        writeFileSync(modified, Buffer.concat([original, Buffer.from("\n")]));
        writeFileSync(created, "export {};\n");
        const first = local();
        expect(first.mode).toBe("local");
        const names = first.projects.map((entry: { project: string }) => entry.project);
        expect(names).toContain("seeded-home");
        expect(names).toContain("seeded-live");
        expect(names).not.toContain("seeded-analyse");
        expect(hashes(local())).toEqual(hashes(first));
        writeFileSync(modified, Buffer.concat([original, Buffer.from("\n\n")]));
        const second = hashes(local());
        expect(second["seeded-home"]).not.toBe(hashes(first)["seeded-home"]);
        expect(second["seeded-live"]).toBe(hashes(first)["seeded-live"]);
      } finally {
        writeFileSync(modified, original);
        rmSync(created, { force: true });
      }
      expect(local().projects).toEqual([]);
    });
  });

  test("rejects invalid options", () => {
    for (const args of [
      ["--mode", "unknown"],
      ["--mode", "affected", "--base"],
      ["--mode", "affected", "--base", "--head", "HEAD"],
      ["--mode", "affected", "--unknown", ""],
    ]) {
      const process = run(...args);
      expect(process.exitCode).not.toBe(0);
      expect(process.stdout.toString()).toBe("");
    }
  });
});

describe("visual preview publication", () => {
  test("combines only selected suites and rejects missing or inconsistent metadata", () => {
    const directory = mkdtempSync(resolve(tmpdir(), "raceiq-preview-"));
    const output = resolve(directory, "pr-preview");
    const base = "a".repeat(40);
    const artifacts = resolve(directory, "artifacts");
    const runCombine = (responsive: boolean, storybook: boolean) => {
      rmSync(output, { recursive: true, force: true });
      return Bun.spawnSync([process.execPath, resolve(root, "packages/tooling/ci/combine-pr-visual-previews.ts")], {
        cwd: directory,
        env: { ...Bun.env, PREVIEW_ROOT: artifacts, PREVIEW_PR: "519", PREVIEW_BASE: base,
          PREVIEW_RESPONSIVE: String(responsive), PREVIEW_STORYBOOK: String(storybook) },
        stdout: "pipe",
        stderr: "pipe",
      });
    };
    try {
      for (const suite of ["responsive", "storybook"]) {
        const artifact = resolve(artifacts, `pr-visual-${suite}-preview`);
        for (const side of ["base", "current"]) {
          const render = resolve(artifact, `${side}-${suite}`);
          mkdirSync(render, { recursive: true });
          writeFileSync(resolve(render, "render.png"), `${side}-${suite}`);
        }
        writeFileSync(resolve(artifact, "pr-number.txt"), "519\n");
        writeFileSync(resolve(artifact, "base-ref.txt"), `${base}\n`);
      }
      for (const [responsive, storybook] of [[true, false], [false, true], [true, true], [false, false]] as const) {
        const result = runCombine(responsive, storybook);
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        expect(existsSync(output)).toBe(responsive || storybook);
        expect(existsSync(resolve(output, "current-responsive/render.png"))).toBe(responsive);
        expect(existsSync(resolve(output, "base-storybook/render.png"))).toBe(storybook);
      }
      const storybookMeta = resolve(artifacts, "pr-visual-storybook-preview/base-ref.txt");
      writeFileSync(storybookMeta, "b".repeat(40));
      expect(runCombine(true, true).exitCode).toBe(1);
      expect(runCombine(false, true).exitCode).toBe(1);
      rmSync(storybookMeta);
      expect(runCombine(true, false).exitCode).toBe(0);
      expect(runCombine(true, true).exitCode).toBe(1);
      expect(existsSync(output)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("required workflow conclusions", () => {
  test("rejects failed, cancelled, and missing selected jobs or matrix rows", () => {
    const workflow = (file: string, job: string, step: string) => {
      const path = resolve(root, `.github/workflows/${file}.yml`);
      const { jobs } = Bun.YAML.parse(readFileSync(path, "utf8")) as {
        jobs: Record<string, { steps: { name: string; with?: { script: string } }[] }>;
      };
      const script = jobs[job]?.steps.find(({ name }) => name === step)?.with?.script;
      if (!script) throw new Error(`Missing workflow gate: ${job}/${step}`);
      return new Function("process", "require", script) as (process: { env: Record<string, string> }, load: NodeJS.Require) => void;
    };
    const browser = workflow("playwright-e2e", "browser-results", "Verify selected browser jobs");
    const receipts = mkdtempSync(resolve(tmpdir(), "raceiq-browser-receipts-"));
    try {
      const env = {
        PLAN: JSON.stringify({ matrix: [{ name: "runner-1", seed: false, units: [{ feature: "fresh-install", part: 1 }] }], nativeWebgpu: false, seedDatabase: false }),
        PREPARE: "skipped", STANDALONE: "false", SEED: "skipped", MATRIX: "success",
        WEBGPU: "skipped", ENABLE_WEBGPU: "true", RECEIPTS: receipts,
      };
      expect(() => browser({ env }, require)).toThrow("fresh-install-1.json");
      writeFileSync(resolve(receipts, "fresh-install-1.json"), JSON.stringify({ status: "timed-out" }));
      expect(() => browser({ env }, require)).toThrow("Feature did not pass: fresh-install-1.json");
      writeFileSync(resolve(receipts, "fresh-install-1.json"), JSON.stringify({ status: "passed" }));
      expect(() => browser({ env }, require)).not.toThrow();
      expect(() => browser({ env: { ...env, MATRIX: "skipped" } }, require)).toThrow("MATRIX: unexpected skipped");
      const seeded = { ...env, PLAN: JSON.stringify({ matrix: [{ name: "runner-1", seed: true, units: [{ feature: "fresh-install", part: 1 }] }], nativeWebgpu: false, seedDatabase: true }) };
      expect(() => browser({ env: { ...seeded, SEED: "success" } }, require)).not.toThrow();
      expect(() => browser({ env: seeded }, require)).toThrow("SEED: unexpected skipped");
    } finally {
      rmSync(receipts, { recursive: true, force: true });
    }
  });
});

describe("Playwright project ownership", () => {
  test("every seeded spec belongs to exactly one project", () => {
    const listed = Bun.spawnSync(["bunx", "playwright", "test", "--config=apps/e2e/playwright.config.ts", "--list", "--reporter=json"], {
      cwd: root, stdout: "pipe", stderr: "pipe", env: { ...Bun.env, CI: "" },
    });
    expect(listed.exitCode, listed.stderr.toString()).toBe(0);
    const projectsBySpec = new Map<string, Set<string>>();
    const visit = (suite: { file?: string; suites?: unknown[]; specs?: { tests: { projectName: string }[] }[] }) => {
      for (const spec of suite.specs ?? []) {
        for (const item of spec.tests) {
          const file = (suite.file ?? "").replaceAll("\\", "/");
          projectsBySpec.set(file, (projectsBySpec.get(file) ?? new Set()).add(item.projectName));
        }
      }
      for (const child of (suite.suites ?? []) as (typeof suite)[]) visit({ file: suite.file, ...child });
    };
    // Files are relative to each project's testDir, so key seeded specs by their path under apps/e2e/tests.
    const report = JSON.parse(listed.stdout.toString()) as { suites: { file: string }[] };
    for (const suite of report.suites) visit(suite);
    const seededSpecs = [...new Bun.Glob("apps/e2e/tests/seeded/**/*.spec.ts").scanSync({ cwd: root })].map((path) => path.replaceAll("\\", "/").slice("apps/e2e/tests/".length));
    expect(seededSpecs.length).toBeGreaterThan(0);
    const owners = (spec: string) => [...(projectsBySpec.get(spec) ?? [])].filter((name) => name.startsWith("seeded-") && name !== "seeded-setup");
    const bad = seededSpecs.filter((spec) => {
      const found = new Set([...(projectsBySpec.get(spec) ?? []), ...(projectsBySpec.get(`../../playwright/tests/${spec}`) ?? []), ...(projectsBySpec.get(`apps/e2e/tests/${spec}`) ?? [])]);
      return found.size !== 1;
    });
    expect(bad, `specs matched by zero or several projects: ${bad.join(", ")}`).toEqual([]);
    expect(owners("seeded/routes/health.spec.ts")).toEqual(["seeded-routes"]);
  });
});

describe("area impact ownership", () => {
  const tasks = JSON.parse(readFileSync(resolve(root, "apps/e2e/turbo.json"), "utf8")).tasks as Record<string, { inputs?: string[]; dependsOn?: string[] }>;

  test("every area-owned glob matches a source file", () => {
    const dead: string[] = [];
    for (const [name, task] of Object.entries(tasks)) {
      if (!name.startsWith("browser:area-")) continue;
      for (const input of task.inputs ?? []) {
        const glob = new Bun.Glob(input.replace("$TURBO_ROOT$/", ""));
        if (!glob.scanSync({ cwd: root, onlyFiles: true }).next().value) dead.push(`${name}: ${input}`);
      }
    }
    expect(dead).toEqual([]);
  });

  test("shared UI excludes exactly the sources the area tasks own", () => {
    const owned = new Set(Object.entries(tasks).filter(([name]) => name.startsWith("browser:area-")).flatMap(([, task]) => (task.inputs ?? []).filter((input) => input.includes("/client/src/"))));
    const excluded = new Set((tasks["browser:ui-shared:impact"]!.inputs ?? []).filter((input) => input.startsWith("!$TURBO_ROOT$/apps/client/src/") && !input.endsWith("/**/*.md") && !input.includes("/paraglide/") && !input.endsWith("/stories/**")).map((input) => input.slice(1)));
    expect(excluded).toEqual(owned);
  });

  test("every impact task dependency exists", () => {
    const missing = Object.entries(tasks).flatMap(([name, task]) => (task.dependsOn ?? []).filter((id) => id.startsWith("browser:") && !tasks[id]).map((id) => `${name} -> ${id}`));
    expect(missing).toEqual([]);
  });
});
