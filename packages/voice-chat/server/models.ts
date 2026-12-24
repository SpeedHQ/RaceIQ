import { join } from "node:path";
import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { LIVE_ENGINEER_SHARED_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import type { VoiceChatModelId } from "@raceiq/shared/platform/voice-chat/protocol";

export interface SpeechAsset {
  name: string;
  sha256: string;
  bytes: number;
}

interface SpeechModel extends SpeechAsset {
  directory: string;
  attribution: string;
}

export interface SpeechModelPaths {
  directory: string;
  vad: string;
  runtime: string;
}

export interface SpeechRuntimePackage {
  package: string;
  sha256: string;
  bytes: number;
}

export const SPEECH_MODEL_RELEASE_BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models";
export const SPEECH_MODEL_FILES = ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"];
export const VAD_ASSET: SpeechAsset = { name: "silero_vad.onnx", sha256: "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6", bytes: 643854 };

export const SPEECH_MODELS: Record<VoiceChatModelId, SpeechModel> = {
  "parakeet-110m": {
    name: "sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8.tar.bz2",
    directory: "sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8",
    sha256: "f628312e9fdf8686374cb01a69425c41732529d540860311f16f37cbc32cfe9b",
    bytes: 108035095,
    attribution: "Parakeet TDT Transducer 110M (English) by NVIDIA, licensed CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/). Source: https://huggingface.co/nvidia/parakeet-tdt_ctc-110m. Converted to ONNX and int8-quantized by the sherpa-onnx project.",
  },
  "parakeet-0.6b-v3": {
    name: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2",
    directory: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
    sha256: "a2bc508667e1016024d4a335627c1f3d866a0b9e70a2279fed299b18e756e3d1",
    bytes: 488251891,
    attribution: "Parakeet TDT 0.6B v3 by NVIDIA, licensed CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/). Source: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3. Converted to ONNX and int8-quantized by the sherpa-onnx project.",
  },
};

export const SPEECH_RUNTIME_VERSION = "2.0.4";
export const SPEECH_RUNTIME_RELEASE_BASE = "https://registry.npmjs.org";
const RUNTIME_WRAPPER: SpeechRuntimePackage = { package: "sherpa-onnx-node", sha256: "0e843137db4beaf61519041dbb3e319055e1c5e6f89f89f47fe69f8f3a806c8a", bytes: 15399 };
const RUNTIME_NATIVE: Record<string, SpeechRuntimePackage> = {
  "win32/x64": { package: "sherpa-onnx-win-x64", sha256: "c06fd841b2b3c62b2c4f31b47a5262c4924d30872c2f4b6ba415f8cc40e44cee", bytes: 9321134 },
  "win32/ia32": { package: "sherpa-onnx-win-ia32", sha256: "af0e7231c13b81bd5c775bb63ff0232ff7da202f9b6612dc2b02e7d608279a19", bytes: 8074809 },
  "win32/arm64": { package: "sherpa-onnx-win-arm64", sha256: "726746f2ffb97df9586a8be2ef2f188d387ab33476486e5585fb612e6077bd19", bytes: 8901508 },
  "darwin/x64": { package: "sherpa-onnx-darwin-x64", sha256: "59357df99ecbb1ce6a665fd6e848ef8c73336e7c934e8b0078b64dbe2f5df05f", bytes: 12045255 },
  "darwin/arm64": { package: "sherpa-onnx-darwin-arm64", sha256: "a282cf279c5e437dc66646508952131da7f98c791bdd7c73f7031dcc406c1be0", bytes: 10822267 },
  "linux/x64": { package: "sherpa-onnx-linux-x64", sha256: "12ea991d3532b9f0780071e52d706ff744b3badacd54600652ea667e9a98c7ab", bytes: 11957555 },
  "linux/arm64": { package: "sherpa-onnx-linux-arm64", sha256: "ac29f524c3746ad7f3ec97c5a6ee90fdae5b4bcf74c08aae558f8f89f3d26a19", bytes: 14753238 },
};

/** The packages that make up the speech runtime on one platform, or null when there is none. */
export function speechRuntimeFor(platform: string = process.platform, arch: string = process.arch): SpeechRuntimePackage[] | null {
  const native = RUNTIME_NATIVE[`${platform}/${arch}`];
  return native ? [RUNTIME_WRAPPER, native] : null;
}

export function speechRuntimePath(root: string): string {
  return join(root, "runtime", `${SPEECH_RUNTIME_VERSION}-${process.platform}-${process.arch}`);
}

export function speechModelFor(language: LiveEngineerCalloutLanguage): VoiceChatModelId {
  return language === "en" ? "parakeet-110m" : "parakeet-0.6b-v3";
}

export function defaultSpeechModelRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.RACEIQ_VOICE_CHAT_MODEL_DIR || join(LIVE_ENGINEER_SHARED_DIR, "speech-models");
}

export function speechModelPaths(root: string, model: VoiceChatModelId): SpeechModelPaths {
  return { directory: join(root, model), vad: join(root, VAD_ASSET.name), runtime: speechRuntimePath(root) };
}
