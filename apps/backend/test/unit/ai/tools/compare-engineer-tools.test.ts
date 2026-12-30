import { afterAll, describe, expect, spyOn, test } from "bun:test";
import * as keystore from "@raceiq/backend-core/runtime/platform/keystore";
import { RequestContext } from "@mastra/core/request-context";
import { compareEngineerAgent } from "../../../../src/mastra/agents/compare-engineer";
import { compareChatAgent } from "../../../../src/mastra/agents/compare-chat";
import { lapChatAgent } from "../../../../src/mastra/agents/lap-chat";
import { lapAnalystAgent } from "../../../../src/mastra/agents/lap-analyst";
import { driverProfilerAgent } from "@raceiq/assistant/mastra/agents/driver-profiler";
import { driverCoachAgent } from "../../../../src/mastra/agents/driver-coach";
import { setupEngineerAgent } from "../../../../src/mastra/agents/setup-engineer";
import { createModelContext } from "@raceiq/assistant/ai/model-provider";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";

// The real store starts a system process to read the driver's own keys.
const getSecret = spyOn(keystore, "getSecret").mockResolvedValue("");
// Choosing a local model asks its server what the model offers.
const localServer = spyOn(globalThis, "fetch").mockImplementation((async () => new Response("", { status: 404 })) as unknown as typeof fetch);
afterAll(() => {
  getSecret.mockRestore();
  localServer.mockRestore();
});
type ToolInspectionAgent = {
  getToolsForExecution(options: {
    requestContext: RequestContext;
  }): Promise<Record<string, unknown>>;
};

async function toolNames(agent: ToolInspectionAgent, gameId?: string): Promise<string[]> {
  const ai = await resolveAi("chat", {
    ...loadSettings(),
    chatProvider: "openai-compatible",
    chatModel: "tool-inspection-model",
  });
  const requestContext = createModelContext(ai, new RequestContext());
  if (!requestContext) throw new Error("Expected local model request context");
  bindLapScope(requestContext, [1], gameId);
  return Object.keys(
    await agent.getToolsForExecution({ requestContext }),
  ).sort();
}

describe("Compare Engineer tools", () => {
  test("preserves each agent's base permissions", async () => {
    const cases: [ToolInspectionAgent, string[]][] = [
      [lapChatAgent, ["compare_channels", "compare_corner_across_laps", "generate_lap_analysis", "get_corner_coaching", "get_corner_metrics", "get_lap_analysis", "get_lap_insights", "get_lap_window", "get_lmu_setup_knowledge", "get_racing_line_delta", "get_segment_gaps", "get_tire_temperature_guide", "get_track_guide", "list_channels", "list_session_laps", "list_track_guides", "select_corner_action"]],
      [lapAnalystAgent, ["compare_channels", "compare_corner_across_laps", "get_corner_metrics", "get_lap_window", "get_lmu_setup_knowledge", "get_racing_line_delta", "get_tire_temperature_guide", "get_track_guide", "list_channels", "list_track_guides", "read_report_windows"]],
      [compareChatAgent, ["compare_channels", "compare_corner_across_laps", "generate_lap_analysis", "get_compare_analysis", "get_corner_metrics", "get_lap_analysis", "get_lap_window", "get_racing_line_delta", "get_tire_temperature_guide", "get_track_guide", "list_channels", "list_track_guides"]],
      [compareEngineerAgent, ["compare_channels", "compare_corner_across_laps", "compare_laps", "generate_lap_analysis", "get_compare_analysis", "get_corner_metrics", "get_lap_analysis", "get_lap_detail", "get_lap_window", "get_racing_line_delta", "get_setup_issues", "get_tire_temperature_guide", "get_track_guide", "list_channels", "list_laps", "list_track_guides"]],
      [setupEngineerAgent, ["apply_changes", "compare_lap_consistency", "compare_laps", "consult_lap_analyst", "delete_version", "get_lap_detail", "get_lap_window", "get_lmu_setup_knowledge", "get_racing_line_delta", "get_setup", "get_setup_issues", "get_symptoms", "get_tire_temperature_guide", "get_track_conditions", "get_version_history", "list_channels", "list_laps", "preview_change", "record_driver_notes", "set_lap_excluded", "undo_last_action", "update_notes"]],
      [driverCoachAgent, ["compare_lap_consistency", "compare_laps", "consult_lap_analyst", "get_corner_coaching", "get_lap_detail", "get_lap_window", "get_lmu_setup_knowledge", "get_racing_line_delta", "get_setup_issues", "get_tire_temperature_guide", "list_channels", "list_laps", "record_drill", "record_driver_notes", "select_corner_action", "set_lap_excluded", "update_notes"]],
      [driverProfilerAgent, ["get_lap_window", "get_racing_line_delta", "list_channels"]],
    ];
    for (const [agent, expected] of cases) expect(await toolNames(agent, "ac-evo")).toEqual(expected);
    for (const agent of [driverCoachAgent, setupEngineerAgent, driverProfilerAgent]) {
      expect(await toolNames(agent, "f1-2025")).not.toContain("compare_f1_setup_to_catalog");
    }
  });
  test("offers the F1 setup catalog only in confirmed F1 contexts", async () => {
    for (const agent of [compareChatAgent, compareEngineerAgent, lapChatAgent, lapAnalystAgent]) {
      expect(await toolNames(agent, "f1-2025")).toContain("compare_f1_setup_to_catalog");
      expect(await toolNames(agent, "ac-evo")).not.toContain("compare_f1_setup_to_catalog");
      expect(await toolNames(agent)).not.toContain("compare_f1_setup_to_catalog");
    }
  });
});
