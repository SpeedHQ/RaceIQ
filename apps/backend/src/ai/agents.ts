/**
 * Agent references for the server runtime.
 *
 * Why this indirection exists:
 *
 *   - Production uses locally constructed singleton agents; it never loads the
 *     dev-only DuckDB-backed Mastra instance.
 *
 *   - Development resolves agents from the full Mastra registry on first AI
 *     use, preserving Studio traces without opening its stores during unrelated
 *     CLI startup.
 *
 * The existing dynamic-import boundary keeps dev-only Mastra packages out of
 * the production bundle while allowing the server to emit traces.
 */
import { resolve } from "node:path";
import type { ExperimentFocus } from "@raceiq/shared/racing/experiments/focus";
import { getLapAnalystAgent as createLapAnalystAgent } from "../mastra/agents/lap-analyst";
import { getLapChatAgent as createLapChatAgent } from "../mastra/agents/lap-chat";
import { getCompareEngineerAgent as createCompareEngineerAgent } from "../mastra/agents/compare-engineer";
import { getCompareChatAgent as createCompareChatAgent } from "../mastra/agents/compare-chat";
import { getSetupEngineerAgent as createSetupEngineerAgent } from "../mastra/agents/setup-engineer";
import { getDriverProfilerAgent as createDriverProfilerAgent } from "../mastra/agents/driver-profiler";
import { getDriverCoachAgent as createDriverCoachAgent } from "../mastra/agents/driver-coach";

export function isMastraSignalMigrationRequiredError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.message.includes("MASTRA_STORAGE_DUCKDB_MIGRATION_REQUIRED_SIGNAL_TABLES") ||
    err.message.includes("MIGRATION REQUIRED: DuckDB observability signal tables need signal IDs");
}

export function shouldUseMastraRuntime(
  nodeEnv = process.env.NODE_ENV,
  argv = process.argv,
): boolean {
  return nodeEnv !== "production" && argv.some((arg) => /(?:^|[\\/])apps[\\/]backend[\\/]src[\\/]index\.ts$/.test(arg));
}

type AgentId = "lap-analyst" | "lap-chat" | "compare-engineer" | "compare-chat" | "setup-engineer" | "driver-profiler" | "driver-coach";
let runtimePromise: Promise<{ getAgent(id: AgentId): unknown } | null> | undefined;
function getRuntime(): Promise<{ getAgent(id: AgentId): unknown } | null> {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      if (process.env.NODE_ENV === "production" || process.env.NODE_ENV === "test" || !shouldUseMastraRuntime()) return null;
      try {
        const { mastra } = await import("../mastra/index");
        return mastra;
      } catch (err) {
        if (!isMastraSignalMigrationRequiredError(err)) throw err;
        const dataDir = process.env.DATA_DIR ?? resolve(process.cwd(), "data");
        console.warn(
          `[AI] Mastra observability migration required at ${dataDir}/mastra-observability.duckdb. ` +
            `Run 'bun run mastra:migrate'. Falling back to non-observable agents for this process.`,
        );
        return null;
      }
    })();
  }
  return runtimePromise;
}

async function getAgent<T>(id: AgentId, create: () => T): Promise<T> {
  const mastra = await getRuntime();
  return (mastra ? mastra.getAgent(id) : create()) as T;
}

export const getLapAnalystAgent = () => getAgent("lap-analyst", createLapAnalystAgent);
export const getLapChatAgent = () => getAgent("lap-chat", createLapChatAgent);
export const getCompareEngineerAgent = () => getAgent("compare-engineer", createCompareEngineerAgent);
export const getCompareChatAgent = () => getAgent("compare-chat", createCompareChatAgent);
export const getSetupEngineerAgent = () => getAgent("setup-engineer", createSetupEngineerAgent);
export const getDriverProfilerAgent = () => getAgent("driver-profiler", createDriverProfilerAgent);
export const getDriverCoachAgent = () => getAgent("driver-coach", createDriverCoachAgent);

/** Which specialist answers a session turn. */
export async function sessionAgentForFocus(focus: ExperimentFocus) {
  return focus === "driver" ? getDriverCoachAgent() : getSetupEngineerAgent();
}
