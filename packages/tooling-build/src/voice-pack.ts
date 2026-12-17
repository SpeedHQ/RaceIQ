import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { zipSync } from "fflate";
import { withVerifiedVoicePackArchive } from "@raceiq/live-engineer/server";
import { ROOT_DIR } from "./root";
import { LIVE_ENGINEER_AUDIO_PACKAGE } from "@raceiq/live-engineer-core/audio-package";
import { installPack, validatePack } from "@raceiq/live-engineer-core/audio-installation";
import { USER_VOICE_PACKS_DIR as INSTALL_ROOT } from "@raceiq/shared/platform/runtime/data-paths";

export const VOICE_SOURCE = resolve(ROOT_DIR, "packages/live-engineer/assets/voices");
const PACK_NAME = "live-engineer";
const USAGE = "Usage: bun packages/tooling-build/src/voice-pack.ts <build [zip-path]|install <zip-path|URL>|export <audio.flac> <voiceId> [displayName]>";

export async function buildPack(source: string, target: string): Promise<void> {
  const manifest = await validatePack(source, LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion);
  const data: Record<string, Uint8Array> = {
    [`${PACK_NAME}/voices/manifest.json`]: new Uint8Array(await readFile(join(source, "manifest.json"))),
  };
  for (const voice of manifest.voices) data[`${PACK_NAME}/voices/${voice.path}`] = new Uint8Array(await readFile(join(source, voice.path)));
  const bytes = zipSync(data, { level: 6 });
  await mkdir(resolve(target, ".."), { recursive: true });
  await writeFile(target, bytes);
  const metadata = { engineVersion: manifest.engineVersion, packageVersion: manifest.packageVersion, language: manifest.language, sha256: createHash("sha256").update(bytes).digest("hex") };
  const metadataPath = /\.zip$/i.test(target) ? target.replace(/\.zip$/i, ".json") : `${target}.json`;
  await writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`);
}

export type ExportRunner = (command: string[]) => Promise<void>;

const runCommand: ExportRunner = async (command) => {
  const executable = process.env.POCKET_TTS_PATH || Bun.which("pocket-tts") || "pocket-tts";
  const proc = Bun.spawn([executable, ...command.slice(1)], { stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  if (await proc.exited !== 0) throw new Error(`pocket-tts ${command[1]} failed`);
};

export async function exportVoice(source: string, audio: string, voiceId: string, displayName = voiceId, run: ExportRunner = runCommand): Promise<void> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(voiceId)) throw new Error("voiceId must be lowercase letters, digits and dashes");
  const out = join(source, `${voiceId}.safetensors`);
  await run(["pocket-tts", "export-voice", resolve(audio), out]);
  const bytes = new Uint8Array(await readFile(out));
  if (!(await stat(out)).isFile() || bytes.length === 0) throw new Error("pocket-tts produced no voice file");
  const manifestPath = join(source, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { defaultVoiceId: string; voices: { voiceId: string; displayName: string; path: string; sha256: string; bytes: number }[] };
  const entry = { voiceId, displayName, path: `${voiceId}.safetensors`, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
  const index = manifest.voices.findIndex((voice) => voice.voiceId === voiceId);
  if (index >= 0) manifest.voices[index] = { ...entry, displayName: displayName === voiceId ? manifest.voices[index]!.displayName : displayName };
  else manifest.voices.push(entry);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

async function main() {
  const [action, argument, voiceId, displayName] = process.argv.slice(2);
  if (action === "build") {
    const target = resolve(argument ?? resolve(ROOT_DIR, `live-engineer-voices-${LIVE_ENGINEER_AUDIO_PACKAGE.language}-${LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion}.zip`));
    await buildPack(VOICE_SOURCE, target);
    console.log(`Built ${target}`);
  } else if (action === "install") {
    if (!argument) throw new Error("Usage: bun packages/tooling-build/src/voice-pack.ts install <zip-path|URL>");
    if (/^https?:\/\//.test(argument)) {
      await withVerifiedVoicePackArchive(argument, fetch, undefined, (archive, sha256) => installPack(archive, INSTALL_ROOT, undefined, sha256));
    } else await installPack(resolve(argument));
    console.log(`Installed ${PACK_NAME} pack in ${INSTALL_ROOT}`);
  } else if (action === "export") {
    if (!argument || !voiceId) throw new Error(USAGE);
    await exportVoice(VOICE_SOURCE, argument, voiceId, displayName);
    console.log(`Exported ${voiceId} into ${VOICE_SOURCE}`);
  } else throw new Error(USAGE);
}

if (import.meta.main) await main();
