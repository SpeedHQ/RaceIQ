import { describe, expect, test } from "bun:test";
import { RequestContext } from "@mastra/core/request-context";
import { compareEngineerAgent } from "../../../src/mastra/agents/compare-engineer";
import { compareChatAgent } from "../../../src/mastra/agents/compare-chat";
import { lapChatAgent } from "../../../src/mastra/agents/lap-chat";
import { lapAnalystAgent } from "../../../src/mastra/agents/lap-analyst";
import { driverProfilerAgent } from "@raceiq/assistant/mastra/agents/driver-profiler";
import { driverCoachAgent } from "../../../src/mastra/agents/driver-coach";
import { setupEngineerAgent } from "../../../src/mastra/agents/setup-engineer";
import { createModelContext } from "@raceiq/assistant/ai/model-provider";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import { loadSettings } from "@raceiq/backend-core/runtime/config/settings";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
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
      [lapChatAgent, ["generate_lap_analysis", "get_corner_coaching", "get_corner_metrics", "get_lap_analysis", "get_lap_insights", "get_lap_window", "get_racing_line_delta", "get_segment_gaps", "get_tire_temperature_guide", "get_track_guide", "list_track_guides", "select_corner_action"]],
      [lapAnalystAgent, ["get_corner_metrics", "get_lap_window", "get_racing_line_delta", "get_tire_temperature_guide", "get_track_guide", "list_track_guides", "read_report_windows"]],
      [compareChatAgent, ["generate_lap_analysis", "get_compare_analysis", "get_corner_metrics", "get_lap_analysis", "get_lap_window", "get_racing_line_delta", "get_tire_temperature_guide", "get_track_guide", "list_track_guides"]],
      [compareEngineerAgent, ["compare_laps", "generate_lap_analysis", "get_compare_analysis", "get_corner_metrics", "get_lap_analysis", "get_lap_detail", "get_lap_window", "get_racing_line_delta", "get_setup_issues", "get_tire_temperature_guide", "get_track_guide", "list_laps", "list_track_guides"]],
      [setupEngineerAgent, ["apply_changes", "compare_lap_consistency", "compare_laps", "consult_lap_analyst", "delete_version", "get_lap_detail", "get_lap_window", "get_racing_line_delta", "get_setup", "get_setup_issues", "get_symptoms", "get_tire_temperature_guide", "get_track_conditions", "get_version_history", "list_laps", "preview_change", "record_driver_notes", "set_lap_excluded", "undo_last_action", "update_notes"]],
      [driverCoachAgent, ["compare_lap_consistency", "compare_laps", "consult_lap_analyst", "get_corner_coaching", "get_lap_detail", "get_lap_window", "get_racing_line_delta", "get_setup_issues", "get_tire_temperature_guide", "list_laps", "record_drill", "record_driver_notes", "select_corner_action", "set_lap_excluded", "update_notes"]],
      [driverProfilerAgent, ["get_lap_window", "get_racing_line_delta"]],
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
  test("exposes comparison and read-only lap tools only", async () => {
    const tools = await toolNames(compareEngineerAgent);
    expect(tools).toEqual([
      "compare_laps",
      "generate_lap_analysis",
      "get_compare_analysis",
      "get_corner_metrics",
      "get_lap_analysis",
      "get_lap_detail",
      "get_lap_window",
      "get_racing_line_delta",
      "get_setup_issues",
      "get_tire_temperature_guide",
      "get_track_guide",
      "list_laps",
      "list_track_guides",
    ]);
    expect(tools).not.toContain("apply_changes");
    expect(tools).not.toContain("delete_version");
  });
  test("registers generation and retrieval under exact snake-case keys", async () => {
    const lapChatTools = await toolNames(lapChatAgent);
    expect(lapChatTools).toContain("get_lap_analysis");
    expect(lapChatTools).toContain("generate_lap_analysis");
    expect(lapChatTools).not.toContain("getLapAnalysisTool");
    expect(lapChatTools).not.toContain("generateLapAnalysisTool");
    const compareChatTools = await toolNames(compareChatAgent);

    expect(compareChatTools).toContain("get_lap_analysis");
    expect(compareChatTools).toContain("get_compare_analysis");
    expect(compareChatTools).toContain("generate_lap_analysis");
    expect(compareChatTools).not.toContain("getLapAnalysisTool");
    expect(compareChatTools).not.toContain("generateLapAnalysisTool");

    const lapAnalystTools = await toolNames(lapAnalystAgent);
    expect(lapAnalystTools).not.toContain("generate_lap_analysis");
  });
});
