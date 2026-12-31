import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  if (runtime) await fetchRuntime();
}

if (import.meta.main) {
  const windows = process.platform === "win32";
  // `--dev` prepares `tauri dev`, which must also start offline and on systems without the reader.
  if (!process.argv.includes("--dev")) {
    await fetchStandingsFiles({ runtime: windows || process.argv.includes("--runtime") });
  } else if (windows) {
    await fetchStandingsFiles({ runtime: true }).catch((error: unknown) => {
      console.warn(`[Dev] Screen standings stay unavailable: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
}
