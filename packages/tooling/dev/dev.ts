import { randomBytes } from "node:crypto";
import { dashboardName } from "./dashboard-name";
import { parseOnboardingOverride } from "@raceiq/backend-core/runtime/options";
import { resolve } from "node:path";
import { availableHttpPort } from "./available-port";
import { normalizeDevOnboardingArgs } from "./onboarding-args";

async function run(command: string[]): Promise<void> {
  const process = Bun.spawn(command, {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await process.exited;
  if (exitCode !== 0) {
    throw new Error(`Command failed (${exitCode}): ${command.join(" ")}`);
  }
}

const onboarding = parseOnboardingOverride(normalizeDevOnboardingArgs(process.argv.slice(2)));

await run(["bun", "run", "dev:proxy"]);
const serverPort = process.env.SERVER_PORT ?? String(await availableHttpPort());
const udpPort = process.env.RACEIQ_DEV_UDP_PORT ?? "5301";
const portlessName = dashboardName();
const environment = {
  ...process.env,
  SERVER_PORT: serverPort,
  MASTRA_STORAGE_URL: process.env.MASTRA_STORAGE_URL ?? `file:${resolve(process.env.DATA_DIR ?? "data", "mastra-model-evals.db")}`,
  RACEIQ_DEV_PORTLESS_NAME: portlessName,
  DEV_LOCAL_AI_PROXY_TOKEN: randomBytes(32).toString("hex"),
  ...(udpPort ? { RACEIQ_DEV_UDP_PORT: udpPort } : {}),
};
console.log(`[Dev] Portless name: ${portlessName}; backend HTTP: ${serverPort}${udpPort ? `; worktree UDP: ${udpPort}` : ""}`);

const serverCommand = ["bun", "--env-file=.env.development", "--watch", "run", "apps/backend/src/bootstrap.ts"];
if (onboarding !== null) {
  serverCommand.push("--onboarding", String(onboarding));
}

const developmentProcesses = Bun.spawn(
  [
    "bunx",
    "concurrently",
    serverCommand.join(" "),
    "bun --env-file=.env.development packages/tooling/dev/client.ts",
  ],
  {
    env: environment,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  },
);

process.exit(await developmentProcesses.exited);
