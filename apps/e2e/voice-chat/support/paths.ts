import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const repoDir = resolve(import.meta.dirname, "../../../..");
export const e2eDir = join(repoDir, "apps", "e2e");
export const engineDir = process.env.RACEIQ_VOICE_E2E_ENGINE_DIR ?? join(tmpdir(), "raceiq-dev-cache", "live-engineer");
export const modelDir = join(engineDir, "speech-models");
export const speechDir = join(e2eDir, "test-results", "voice-speech");
