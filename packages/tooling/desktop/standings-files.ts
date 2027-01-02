import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { fileURLToPath } from "node:url";

// The text recognition models and runtime of the screen standings reader, bundled in the Windows app.
const directory = fileURLToPath(new URL("../../../apps/desktop/standings-models", import.meta.url));

interface Download {
  url: string;
  sha256: string;
}

const MODELS: (Download & { file: string })[] = [
  {
    file: "ch_PP-OCRv4_rec_infer.onnx",
    url: "https://huggingface.co/SWHL/RapidOCR/resolve/1cfba2e90fc938db55889873735088de210cc173/PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx",
    sha256: "48fc40f24f6d2a207a2b1091d3437eb3cc3eb6b676dc3ef9c37384005483683b",
  },
  {
    file: "en_PP-OCRv5_rec_mobile.onnx",
    url: "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/rec/en_PP-OCRv5_rec_mobile.onnx",
    sha256: "c3461add59bb4323ecba96a492ab75e06dda42467c9e3d0c18db5d1d21924be8",
  },
];

const RUNTIME_NAME = "onnxruntime-win-x64-1.31.0";
const RUNTIME: Download = {
  url: `https://github.com/microsoft/onnxruntime/releases/download/v1.31.0/${RUNTIME_NAME}.zip`,
  sha256: "3958d8a44984160692c1b4ffd0de3cb48f8c39f9d34bb31e433db06e30b82195",
};
const RUNTIME_MEMBERS = [
  { member: "lib/onnxruntime.dll", file: "onnxruntime.dll", sha256: "0c42dc4e278f0968fdf9ebf1b1e54a74c657a9942e70803e453c91993451cf4c" },
  { member: "LICENSE", file: "onnxruntime-LICENSE.txt", sha256: "c250d6278f0b47a6439fb7592b08b58a55eb9f535aa49a1db63211c3f982b674" },
  { member: "ThirdPartyNotices.txt", file: "onnxruntime-ThirdPartyNotices.txt", sha256: "c53a76501ef60db6f865f20599f220761201ac4057683acefdab37d861b86622" },
];

// onnxruntime.dll needs these, and not every PC has the Visual C++ runtime installed.
const VISUAL_CPP_FILES = ["msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll"];
// The toolset that linked the pinned onnxruntime.dll. Code from a newer toolset can crash on an older runtime.
const VISUAL_CPP_MINIMUM = [14, 44, 0];

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isPresent({ file, sha256: expected }: { file: string; sha256: string }): boolean {
  const path = join(directory, file);
  return existsSync(path) && sha256(readFileSync(path)) === expected;
}

function save(file: string, expected: string, bytes: Uint8Array): void {
  const actual = sha256(bytes);
  if (actual !== expected) throw new Error(`${file} has SHA-256 ${actual}, expected ${expected}`);
  const path = join(directory, file);
  writeFileSync(`${path}.part`, bytes);
  renameSync(`${path}.part`, path);
}

function compareVersions(left: number[], right: number[]): number {
  return left.map((part, index) => part - right[index]!).find((difference) => difference !== 0) ?? 0;
}

/** The newest complete redistributable folder that is new enough for ONNX Runtime, out of the paths of all its DLLs. */
export function newestVisualCppFolder(paths: string[]): string | null {
  const folders = new Map<string, Set<string>>();
  for (const path of paths) {
    const folder = win32.dirname(path);
    folders.set(folder, (folders.get(folder) ?? new Set()).add(win32.basename(path).toLowerCase()));
  }
  const usable = [...folders].flatMap(([folder, files]) => {
    const version = folder.match(/\\MSVC\\(\d+)\.(\d+)\.(\d+)\\x64\\/i)?.slice(1).map(Number);
    if (!version || compareVersions(version, VISUAL_CPP_MINIMUM) < 0) return [];
    return VISUAL_CPP_FILES.every((file) => files.has(file)) ? [{ folder, version }] : [];
  });
  return usable.sort((left, right) => compareVersions(right.version, left.version))[0]?.folder ?? null;
}

function copyVisualCppRuntime(): void {
  const vswhere = join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (!existsSync(vswhere)) throw new Error(`The Visual C++ runtime comes from Visual Studio or its Build Tools, but ${vswhere} is missing`);
  const { exitCode, stdout, stderr } = Bun.spawnSync([vswhere, "-products", "*", "-utf8", "-find", "VC\\Redist\\MSVC\\*\\x64\\*.CRT\\*.dll"]);
  if (exitCode !== 0) throw new Error(`vswhere could not look for the Visual C++ runtime: ${stderr.toString()}${stdout.toString()}`);
  const folder = newestVisualCppFolder(stdout.toString().split(/\r?\n/).filter(Boolean));
  if (!folder) {
    throw new Error(`No Visual C++ x64 redistributable ${VISUAL_CPP_MINIMUM.slice(0, 2).join(".")} or newer was found. Install the latest "MSVC x64/x86 build tools" with the Visual Studio Installer`);
  }
  for (const file of VISUAL_CPP_FILES) {
    const bytes = readFileSync(join(folder, file));
    const expected = sha256(bytes);
    // A running app keeps its copy locked, so an equal file is never written again.
    if (!isPresent({ file, sha256: expected })) save(file, expected, bytes);
  }
}

async function download({ url, sha256: expected }: Download): Promise<Uint8Array> {
  const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actual = sha256(bytes);
  if (actual !== expected) throw new Error(`${url} has SHA-256 ${actual}, expected ${expected}`);
  return bytes;
}

async function fetchRuntime(): Promise<void> {
  if (RUNTIME_MEMBERS.every(isPresent)) return;
  const workDir = mkdtempSync(join(tmpdir(), "raceiq-onnxruntime-"));
  try {
    const archive = join(workDir, "onnxruntime.zip");
    writeFileSync(archive, await download(RUNTIME));
    // Git for Windows puts GNU tar on the PATH, which cannot read zip files.
    const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
    const members = RUNTIME_MEMBERS.map(({ member }) => `${RUNTIME_NAME}/${member}`);
    const { exitCode, stderr } = Bun.spawnSync([tar, "-xf", archive, "-C", workDir, ...members]);
    if (exitCode !== 0) throw new Error(`Could not unpack ONNX Runtime: ${stderr.toString()}`);
    for (const { member, file, sha256: expected } of RUNTIME_MEMBERS) save(file, expected, readFileSync(join(workDir, RUNTIME_NAME, member)));
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function fetchStandingsFiles({ runtime }: { runtime: boolean }): Promise<void> {
  mkdirSync(directory, { recursive: true });
  for (const model of MODELS) {
    if (!isPresent(model)) save(model.file, model.sha256, await download(model));
  }
  if (!runtime) return;
  await fetchRuntime();
  if (process.platform === "win32") copyVisualCppRuntime();
}

if (import.meta.main) {
  const windows = process.platform === "win32";
  // `--dev` prepares `tauri dev`, which must also start offline and on systems without the reader.
  if (!process.argv.includes("--dev")) {
    await fetchStandingsFiles({ runtime: windows || process.argv.includes("--runtime") });
  } else if (windows) {
    await fetchStandingsFiles({ runtime: true }).catch((error: unknown) => {
      console.warn(`[Dev] Screen standings may stay unavailable: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
}
