import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(import.meta.dir, "../../../../scripts/voice/setup-omnivoice.ps1");
const fakeToolSource = resolve(import.meta.dir, "../fixtures/omnivoice-fake-tool.cs");
const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
const powershell = join(systemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
const pwsh = Bun.which("pwsh");
const allTools = ["bun", "node", "ffmpeg", "python", "nvidia-smi", "winget"];

describe.concurrent.skipIf(process.platform !== "win32")("OmniVoice setup on Windows", () => {
  let root: string;
  let fakeTool: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "raceiq-omnivoice-"));
    fakeTool = join(root, "fake-tool.exe");
    const compiled = Bun.spawnSync([
      powershell, "-NoProfile", "-NonInteractive", "-Command",
      `$ErrorActionPreference = 'Stop'; Add-Type -Path '${fakeToolSource}' -OutputAssembly '${fakeTool}' -OutputType ConsoleApplication`,
    ]);
    if (!compiled.success) throw new Error(compiled.stderr.toString());
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  function checkout(tools: string[]) {
    const directory = mkdtempSync(join(root, "checkout-"));
    const bin = join(directory, "bin");
    const log = join(directory, "tools.log");
    const voice = join(directory, "scripts/voice");
    mkdirSync(bin);
    mkdirSync(voice, { recursive: true });
    copyFileSync(script, join(voice, "setup-omnivoice.ps1"));
    writeFileSync(join(directory, "package.json"), JSON.stringify({ packageManager: "bun@1.5.0" }));
    for (const tool of tools) copyFileSync(fakeTool, join(bin, `${tool}.exe`));

    const run = async (args: string[] = [], env: Record<string, string> = {}) => {
      writeFileSync(log, "");
      const child = Bun.spawn(
        [powershell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(voice, "setup-omnivoice.ps1"), ...args],
        {
          env: {
            SystemRoot: systemRoot,
            TEMP: directory,
            TMP: directory,
            LOCALAPPDATA: directory,
            PATHEXT: ".COM;.EXE;.BAT;.CMD",
            PATH: bin,
            FAKE_BIN: bin,
            FAKE_LOG: log,
            ...env,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [exitCode, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      return {
        exitCode,
        stdout,
        stderr,
        calls: readFileSync(log, "utf8").split("\n").filter(Boolean),
      };
    };
    return { directory, run };
  }

  const installs = (calls: string[]) => calls.filter((call) => call.startsWith("winget"));
  const packages = (calls: string[]) => calls.filter((call) => call.includes("pip install"));

  test("installs the GPU build and OmniVoice only inside the checkout", async () => {
    const { directory, run } = checkout(allTools);
    const result = await run();

    expect(result.exitCode).toBe(0);
    expect(installs(result.calls)).toEqual([]);
    expect(packages(result.calls)).toHaveLength(2);
    expect(packages(result.calls).every((call) => call.startsWith("venv-python"))).toBe(true);
    expect(packages(result.calls)[0]).toContain("torch==2.8.0+cu128");
    expect(packages(result.calls)[1]).toContain("omnivoice==0.2.1 soundfile");
    expect(existsSync(join(directory, "scripts/voice/output"))).toBe(true);
    expect(result.stdout).toContain("omnivoice-infer");
  });

  test("a second run reuses Python and the virtual environment", async () => {
    const { run } = checkout(allTools);
    await run();
    const second = await run();

    expect(second.exitCode).toBe(0);
    expect(installs(second.calls)).toEqual([]);
    expect(second.calls.filter((call) => call.startsWith("python"))).toEqual([]);
  });

  test("-Cpu ignores the GPU, also after a GPU setup", async () => {
    const { run } = checkout(allTools);
    await run();
    const result = await run(["-Cpu"]);

    expect(result.exitCode).toBe(0);
    expect(result.calls.some((call) => call.startsWith("nvidia-smi"))).toBe(false);
    expect(packages(result.calls)[0]).toContain("torch==2.8.0+cpu");
    expect(result.calls.join("\n")).not.toContain("+cu128");
  });

  test("a machine without an NVIDIA driver gets the CPU build", async () => {
    const { run } = checkout(allTools.filter((tool) => tool !== "nvidia-smi"));
    const result = await run();

    expect(result.exitCode).toBe(0);
    expect(packages(result.calls)[0]).toContain("torch==2.8.0+cpu");
  });

  test("an older driver gets the build it can run", async () => {
    const { run } = checkout(allTools);
    const result = await run([], { FAKE_CUDA: "CUDA Version: 12.7" });

    expect(result.exitCode).toBe(0);
    expect(packages(result.calls)[0]).toContain("torch==2.8.0+cu126");
  });

  test.each([
    ["bun", "Oven-sh.Bun"],
    ["ffmpeg", "Gyan.FFmpeg"],
    ["python", "Python.Python.3.11"],
  ])("installs only %s when it is the missing tool", async (missing, id) => {
    const { run } = checkout(allTools.filter((tool) => tool !== missing));
    const result = await run(["-Cpu"]);

    expect(result.exitCode).toBe(0);
    expect(installs(result.calls).map((call) => call.split(" ")[3])).toEqual([id]);
  });

  test("continues when winget reports that the missing tool is already installed", async () => {
    const { run } = checkout(allTools.filter((tool) => tool !== "ffmpeg"));
    const result = await run([], { FAKE_WINGET_EXIT: "-1978335135" });

    expect(result.exitCode).toBe(0);
    expect(installs(result.calls)).toHaveLength(1);
    expect(installs(result.calls)[0]).toContain("--no-upgrade");
  });

  test("stops instead of reporting success when the environment's Python cannot start", async () => {
    const { run } = checkout(allTools);
    const result = await run([], { FAKE_BREAK_VENV: "1" });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("'PyTorch GPU wheel'");
    expect(result.stderr).toContain("could not start");
    expect(result.stdout).not.toContain("is ready");
  });

  test("selects a supported Node.js with nvm", async () => {
    const { run } = checkout([...allTools.filter((tool) => tool !== "node"), "nvm"]);
    const result = await run();

    expect(result.exitCode).toBe(0);
    expect(result.calls).toContain("nvm install 22");
    expect(result.calls).toContain("nvm use 22");
    expect(installs(result.calls)).toEqual([]);
  });

  test.each([
    ["winget is missing", ["bun", "node", "python"], {}, ["'FFmpeg'", "winget missing"]],
    ["winget fails", ["bun", "node", "python", "winget"], { FAKE_FAIL: "winget install" }, ["'FFmpeg'", "winget could not install"]],
    ["Node.js and nvm are missing", ["bun", "ffmpeg", "python"], {}, ["'Node.js'", "nvm is missing"]],
    ["Bun is too old", allTools, { FAKE_BUN: "1.3.14" }, ["'Bun'", "1.5.0 or newer"]],
    ["Python is too new", allTools, { FAKE_PYTHON: "3.14 win-amd64" }, ["'Python'", "Python unsupported", "3.10 to 3.13"]],
    ["Python is 32-bit", allTools, { FAKE_PYTHON: "3.11 win32" }, ["'Python'", "Python unsupported"]],
    ["the driver is too old", allTools, { FAKE_CUDA: "CUDA Version: 11.8" }, ["'GPU detection'", "GPU wheel unavailable", "-Cpu"]],
    ["the GPU wheel does not install", allTools, { FAKE_FAIL: "torch==2.8.0+cu128" }, ["'PyTorch GPU wheel'", "-Cpu"]],
    ["pip cannot install OmniVoice", allTools, { FAKE_FAIL: "omnivoice==" }, ["'OmniVoice packages'", "pip failed"]],
    ["the installed packages do not work", allTools, { FAKE_FAIL: "import torch" }, ["'Installation check'"]],
  ] as [string, string[], Record<string, string>, string[]][])("stops and names the step when %s", async (_, tools, env, messages) => {
    const { run } = checkout(tools);
    const result = await run([], env);

    expect(result.exitCode).toBe(1);
    for (const message of messages) expect(result.stderr).toContain(message);
    expect(result.stdout).not.toContain("is ready");
  });

  test("asks to delete an incomplete virtual environment instead of replacing it", async () => {
    const { directory, run } = checkout(allTools);
    mkdirSync(join(directory, ".venv"));
    writeFileSync(join(directory, ".venv/keep.txt"), "mine");
    const result = await run();

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("'Virtual environment'");
    expect(readFileSync(join(directory, ".venv/keep.txt"), "utf8")).toBe("mine");
  });
});

test.skipIf(process.platform === "win32" || !pwsh)("OmniVoice setup stops with one line outside Windows", () => {
  const result = Bun.spawnSync([pwsh!, "-NoProfile", "-NonInteractive", "-File", script]);

  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString().trim()).toBe("Windows only");
});
