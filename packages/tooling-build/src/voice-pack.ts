import { basename, resolve } from "node:path";
import { createLiveEngineerEngineService, withVerifiedVoicePackArchive } from "@raceiq/live-engineer/server";
import { liveEngineerVoicePackageUrl } from "@raceiq/live-engineer-core/audio-package";
import { installedVoicePackRoot, installPack, validatePack } from "@raceiq/live-engineer-core/audio-installation";
import { isLiveEngineerCalloutLanguage, LIVE_ENGINEER_CALLOUT_LANGUAGES, type LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { USER_VOICE_PACKS_DIR as INSTALL_ROOT } from "@raceiq/shared/platform/runtime/data-paths";

const USAGE = "Usage: bun packages/tooling-build/src/voice-pack.ts install <lang|zip-path|URL> | engine | ensure";
const ARCHIVE_NAME = /^live-engineer-voices-([a-z]{2})-\d+\.\d+\.\d+\.zip$/;

function languageOfArchive(source: string): LiveEngineerCalloutLanguage {
  const language = ARCHIVE_NAME.exec(basename(source.split("?")[0]!))?.[1];
  if (!isLiveEngineerCalloutLanguage(language)) throw new Error("Cannot infer the language from the archive name; expected live-engineer-voices-<lang>-<version>.zip");
  return language;
}

export async function installVoicePack(source: string): Promise<LiveEngineerCalloutLanguage> {
  const requested = isLiveEngineerCalloutLanguage(source) ? source : null;
  const language = requested ?? languageOfArchive(source);
  const url = requested ? liveEngineerVoicePackageUrl(requested) : source;
  if (requested || /^https?:\/\//.test(source)) {
    await withVerifiedVoicePackArchive(url, fetch, undefined, (archive, sha256) => installPack(archive, language, INSTALL_ROOT, undefined, sha256));
  } else await installPack(resolve(source), language);
  return language;
}

async function installEngine() {
  const service = createLiveEngineerEngineService({ loadSettings: () => ({ pocketTtsPath: "" }) });
  const status = await service.install();
  if (status.state === "unsupported") throw new Error(`No Pocket TTS engine build for ${process.platform}/${process.arch}`);
  const path = service.installedExecutable();
  if (!path) throw new Error(status.error ?? "Pocket TTS engine install failed");
  console.log(`Installed Pocket TTS ${status.version} at ${path}`);
}

/** Opt-in via RACEIQ_VOICE_DOWNLOAD: installs the engine and every language pack missing from the shared cache; never fails `bun install`. */
async function ensureInstalled() {
  if (!process.env.RACEIQ_VOICE_DOWNLOAD) return;
  const tasks: Array<Promise<void>> = [];
  const engine = createLiveEngineerEngineService({ loadSettings: () => ({ pocketTtsPath: "" }) });
  if (!engine.installedExecutable() && engine.getStatus().state !== "unsupported") tasks.push(installEngine());
  for (const language of LIVE_ENGINEER_CALLOUT_LANGUAGES) {
    tasks.push(validatePack(installedVoicePackRoot(language, INSTALL_ROOT), language).then(
      () => undefined,
      async () => { await installVoicePack(language); console.log(`Installed ${language} live-engineer voice pack in ${INSTALL_ROOT}`); },
    ));
  }
  for (const result of await Promise.allSettled(tasks)) {
    if (result.status === "rejected") console.warn(`Live-engineer voice download skipped: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
  }
}

async function main() {
  const [action, source] = process.argv.slice(2);
  if (action === "engine") return installEngine();
  if (action === "ensure") return ensureInstalled();
  if (action !== "install" || !source) throw new Error(USAGE);
  const language = await installVoicePack(source);
  console.log(`Installed ${language} live-engineer voice pack in ${INSTALL_ROOT}`);
}

if (import.meta.main) await main();
