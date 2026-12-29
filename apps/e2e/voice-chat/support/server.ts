import { join } from "node:path";
import { availablePorts } from "@raceiq/e2e-support/server/available-ports";
import { startIsolatedServer, type IsolatedServer } from "../../support/server/isolated-server";
import { e2eDir, engineDir, modelDir, speechDir } from "./paths";

export type VoiceServer = IsolatedServer;

export async function startVoiceServer(name: string): Promise<VoiceServer> {
  const [udpPort] = await availablePorts("udp");
  return startIsolatedServer({
    name,
    port: 3190,
    udpPort,
    dataDir: join(e2eDir, "test-results", `test-data-voice-${name}`),
    logPath: join(speechDir, `server-${name}.log`),
    env: {
      PW_SKIP_STARTUP_SPLIT_MIGRATION: "1",
      PW_SEED_SCREENSHOTS: "1",
      PW_SEED_GAMES: "fm-2023",
      RACEIQ_LIVE_ENGINEER_DIR: engineDir,
      RACEIQ_VOICE_CHAT_MODEL_DIR: modelDir,
    },
  });
}
