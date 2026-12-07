import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

const root = resolve(import.meta.dir, "../../..");
const selector = resolve(root, "scripts/ci/affected-verification.ts");
const queryInventory = {
  tasks: [
    ...Object.keys(JSON.parse(readFileSync(resolve(root, "playwright/turbo.json"), "utf8")).tasks as object)
      .map((task) => `raceiq-e2e#${task}`),
    ...["tracks-catalogue", "cars-catalogue", "lap-replay", "sessions-page", "session-analyse"].map((owner) => `@raceiq/${owner}#e2e:impact`),
    "@raceiq/backend#bench:replay",
  ].map((taskId) => ({ taskId, directory: ".", inputs: { "scripts/i18n/check-message-keys.ts": "hash" }, dependencies: [] })),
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
      "diff --name-status --no-renames -z a b": ["M\0scripts/i18n/check-message-keys.ts\0"],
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
    expect(selection.browserMatrix).toHaveLength(11);
    expect(selection.browserMatrix.filter((row: { serverSet: string }) => row.serverSet === "seeded")).toHaveLength(7);
    expect(selection.seedDatabase).toBe(true);
    expect(selection.nativeWebgpu).toBe(true);
    expect(selection.responsive).toBe(true);
    expect(selection.storybook).toBe(true);
    expect(selection.benchmark).toBe(true);
    const nonPr = JSON.parse(run("--mode", "full", "--scope", "non-pr").stdout.toString());
    expect(nonPr.benchmark).toBe(false);
    expect(nonPr.expected.test).toBe(true);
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
    const selectChanges = (mutate: () => void, restore: () => void, extraArgs: string[] = []) => {
      git("read-tree", base);
      mutate();
      git("add", "-A");
      const head = snapshot(base);
      git("update-ref", "refs/heads/main", head);
      try {
        return JSON.parse(command([process.execPath, resolve(fixture, "scripts/ci/affected-verification.ts"), "--mode", "affected", "--base", base, "--head", head, ...extraArgs]));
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
    const projects = (selection: { browserMatrix: { projects: string[] }[] }) =>
      new Set(selection.browserMatrix.flatMap((row) => row.projects));
    const assertAffected = (selection: { mode: string; reason: string }) => expect(selection.mode, selection.reason).toBe("affected");

    beforeAll(() => {
      fixture = mkdtempSync(resolve(tmpdir(), "raceiq-impact-real-"));
      // Preserve the real workspace graph and task configuration without hashing unrelated source files.
      const fixtureFiles = [
        ".gitignore",
        "UNRELEASED.md",
        "client/index.html",
        "client/src/main.tsx",
        "client/src/components/home/HomePageView.tsx",
        "client/src/components/tunes/ExperimentWorkspace.tsx",
        "client/src/components/tunes/experiment/ExperimentList.tsx",
        "client/src/components/ui/table.tsx",
        "client/src/routes/index.tsx",
        "client/src/routes/fm23/index.tsx",
        "client/src/routes/$gameid/experiments.$experimentId.tsx",
        "client/src/routes/$gameid/cars.tsx",
        "client/src/routes/$gameid/tracks.index.tsx",
        "packages/cars-catalogue/ui/cars/CarsPage.tsx",
        "packages/cars-catalogue/test/e2e/lmu-cars.spec.ts",
        "packages/cars-catalogue/server/car-routes.ts",
        "packages/tracks-catalogue/server/catalog-routes.ts",
        "server/db/discovered-cars.ts",
        "server/db/lap-read-queries.ts",
        "server/db/schema.ts",
        "server/db/track-queries.ts",
        "server/session-capture/frame-time.ts",
        "server/telemetry/replay.ts",
        "packages/game-ac-evo/src/game-parser.ts",
        "packages/capture-formats/src/session/framing.ts",
        "packages/game-f1-2025/test/e2e/f1-2025-recording.test.ts",
        "apps/backend/test/benchmarks/replay-process-bench.ts",
        "test/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz",
        "test/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z/fixture.json",
        "server/session-capture/direct-recorder.ts",
        "apps/backend/test/session-capture/direct-recorder.test.ts",
        "packages/game-lmu/test/e2e/browser/settings/lmu-recording-policy.spec.ts",
        "playwright/tests/seeded/settings/storage.spec.ts",
        "bun.lock",
        "scripts/ci/affected-verification.ts",
        "playwright/config/projects.ts",
        "playwright/config/runtime.ts",
        "packages/tracks-catalogue/ui/track/TrackCard.tsx",
        "packages/tracks-catalogue/test/e2e/tracks.spec.ts",
        "packages/lap-replay/test/e2e/compare/spectate-transition.spec.ts",
        "playwright/tests/tunes/fm23.spec.ts",
        "playwright/tests/responsive/mobile-screenshots.spec.ts",
        "scripts/i18n/check-message-keys.ts",
        "apps/desktop/src-tauri/Cargo.toml",
        "client/.storybook/main.ts",
        "playwright/tests/setup/seeded-startup.spec.ts",
        "docs/adr/0016-task-level-affected-verification.md",
        "playwright/tests/fresh-install/fresh-install.spec.ts",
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
      else copyFileSync(source, destination);
    }
      symlinkSync(resolve(root, "node_modules"), resolve(fixture, "node_modules"), "junction");
      git("init", "-b", "main");
      git("config", "core.autocrlf", "false");
      git("add", ".");
      base = snapshot();
    }, 60_000);

    afterAll(() => rmSync(fixture, { recursive: true, force: true }));

    scenario("feature UI change selects its owner and consumers, not peers", () => {
      const feature = select("packages/tracks-catalogue/ui/track/TrackCard.tsx");
      assertAffected(feature);
      expect(projects(feature).has("tracks-catalogue")).toBe(true);
      expect(projects(feature).has("sessions-page")).toBe(true);
      expect(projects(feature).has("cars-catalogue")).toBe(false);
    });

    scenario("docs and policy notes run only the test check", () => {
      const docs = select("docs/adr/0016-task-level-affected-verification.md");
      assertAffected(docs);
      expect(docs.browserMatrix).toHaveLength(0);
      expect(docs.seedDatabase || docs.nativeWebgpu || docs.responsive || docs.storybook || docs.build || docs.desktop).toBe(false);
      expect(docs.expected.test).toBe(true);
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
      return Bun.spawnSync([process.execPath, resolve(root, "scripts/ci/combine-pr-visual-previews.ts")], {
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
        PLAN: JSON.stringify({ matrix: [{ name: "fresh", serverSet: "fresh" }], nativeWebgpu: false, seedDatabase: false }),
        PREPARE: "skipped", STANDALONE: "false", SEED: "skipped", MATRIX: "success",
        WEBGPU: "skipped", ENABLE_WEBGPU: "true", RECEIPTS: receipts,
      };
      expect(() => browser({ env }, require)).toThrow("fresh.txt");
      writeFileSync(resolve(receipts, "fresh.txt"), "fresh");
      expect(() => browser({ env }, require)).not.toThrow();
      expect(() => browser({ env: { ...env, MATRIX: "skipped" } }, require)).toThrow("MATRIX: unexpected skipped");
    } finally {
      rmSync(receipts, { recursive: true, force: true });
    }
  });
});
