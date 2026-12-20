import type { AlternateLapAnalysis } from "@raceiq/assistant/ai/generate-lap-analysis";
import { findCodexExecutable } from "./executable";
import { CodexRuntimeError } from "./runtime";
import { codexSupervisor } from "./supervisor";

const model = "gpt-6-luna";
const reportModel = `codex-cli:${model}`;
let active = false;

export function createCodexLapAnalysis(): AlternateLapAnalysis | null {
  const executable = findCodexExecutable("");
  return executable ? createCodexLapAnalysisAdapter([executable]) : null;
}

export function createCodexLapAnalysisAdapter(command: readonly string[]): AlternateLapAnalysis {

  return {
    provider: "codex-cli",
    model: reportModel,
    async generate({ prompt, schema }) {
      if (active) throw new Error("Codex is already analyzing a lap. Wait for that analysis to finish.");
      active = true;
      try {
        const result = await codexSupervisor.run({
          command,
          model,
          prompt: `Use only the evidence below; this task has no tools.\n${prompt}`,
          schema,
          effort: "medium",
        });
        return {
          analysis: result.text,
          usage: {
            inputTokens: result.usage.inputTokens ?? 0,
            outputTokens: result.usage.outputTokens ?? 0,
            costUsd: 0,
            durationMs: result.latencyMs,
            model: reportModel,
          },
        };
      } catch (error) {
        // Avoid leaking child process output or local paths into the browser.
        if (error instanceof CodexRuntimeError) {
          if (error.code === "not-signed-in") {
            throw new Error("Run codex login on this computer and sign in with ChatGPT, then try again.");
          }
          throw error;
        }
        throw new Error("Codex could not complete lap analysis. Check your CLI installation and try again.");
      } finally {
        active = false;
      }
    },
  };
}
