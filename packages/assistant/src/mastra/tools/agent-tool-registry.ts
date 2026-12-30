import type { ToolSet } from "@mastra/core/tools";
import { compareChannelsTool } from "./compare-channels";
import { getCornerCoachingTool, selectCornerActionTool } from "./corner-coaching";
import { f1BatteryUseTool } from "./f1-battery-use";
import { compareF1SetupToCatalogTool } from "./f1-setup-compare";
import { createCornerMetricsTool, type ResolveLapCorners } from "./corner-metrics";
import { getCompareAnalysisTool } from "./compare-analysis";
import { getLapAnalysisTool, getGenerateLapAnalysisTool, type GenerateLapAnalysis } from "./lap-analysis";
import { getLapInsightsTool } from "./lap-insights";
import { getSegmentGapsTool } from "./segment-gaps";
import { listSessionLapsTool } from "./session-laps";
import { getTrackGuideTool, listTrackGuidesTool } from "./track-guide";
import { lapEvidenceTools, reportWindowsTool } from "./lap-evidence";
import { lapScopeGameId } from "./lap-scope";
import { raceEngineerLiveTools } from "./race-engineer-live";

type NamedTools<K extends string> = Record<K, ToolSet[string]>;
type SessionReadToolKey = "listLapsTool" | "getLapDetailTool" | "getSetupIssuesTool" | "compareLapsTool";
type SessionToolKey = SessionReadToolKey | "consultLapAnalystTool" | "compareLapConsistencyTool" | "setLapExcludedTool" | "updateNotesTool" | "recordDriverNotesTool";
export type CompareEngineerToolInput = NamedTools<SessionReadToolKey>;
export type SetupEngineerToolInput = NamedTools<SessionToolKey | "getSetupTool" | "getSymptomsTool" | "getTrackConditionsTool" | "getVersionHistoryTool" | "previewChangeTool" | "applyChangesTool" | "deleteVersionTool" | "undoLastActionTool">;
export type DriverCoachToolInput = NamedTools<SessionToolKey | "recordDrillTool">;

export type ExtraTools = Record<string, ToolSet[string]>;

function withLapComparison<T extends object>(baseTools: T, extraTools: ExtraTools) {
  const tools = { ...extraTools, compare_channels: compareChannelsTool, ...baseTools } as T;
  const f1Tools = { ...tools, get_battery_use: f1BatteryUseTool, compare_f1_setup_to_catalog: compareF1SetupToCatalogTool };
  return ({ requestContext }: { requestContext?: { get(key: string): unknown } }): T =>
    lapScopeGameId(requestContext) === "f1-2025" ? f1Tools : tools;
}

export const agentToolRegistry = {
  lapChat(resolveLapCorners: ResolveLapCorners, generateLapAnalysis: GenerateLapAnalysis, extraTools: ExtraTools = {}) {
    return withLapComparison({
      ...lapEvidenceTools,
      get_corner_coaching: getCornerCoachingTool,
      select_corner_action: selectCornerActionTool,
      get_track_guide: getTrackGuideTool,
      list_track_guides: listTrackGuidesTool,
      get_corner_metrics: createCornerMetricsTool(resolveLapCorners),
      get_lap_insights: getLapInsightsTool,
      get_segment_gaps: getSegmentGapsTool,
      list_session_laps: listSessionLapsTool,
      get_lap_analysis: getLapAnalysisTool,
      generate_lap_analysis: getGenerateLapAnalysisTool(generateLapAnalysis),
    }, extraTools);
  },
  lapAnalyst(resolveLapCorners: ResolveLapCorners, extraTools: ExtraTools = {}) {
    return withLapComparison({
      ...lapEvidenceTools,
      read_report_windows: reportWindowsTool,
      get_corner_metrics: createCornerMetricsTool(resolveLapCorners),
      get_track_guide: getTrackGuideTool,
      list_track_guides: listTrackGuidesTool,
    }, extraTools);
  },
  compareChat(resolveLapCorners: ResolveLapCorners, generateLapAnalysis: GenerateLapAnalysis, extraTools: ExtraTools = {}) {
    return withLapComparison({
      ...lapEvidenceTools,
      get_track_guide: getTrackGuideTool,
      list_track_guides: listTrackGuidesTool,
      get_corner_metrics: createCornerMetricsTool(resolveLapCorners),
      get_lap_analysis: getLapAnalysisTool,
      get_compare_analysis: getCompareAnalysisTool,
      generate_lap_analysis: getGenerateLapAnalysisTool(generateLapAnalysis),
    }, extraTools);
  },
  compareEngineer(resolveLapCorners: ResolveLapCorners, generateLapAnalysis: GenerateLapAnalysis, setupEngineerTools: CompareEngineerToolInput, extraTools: ExtraTools = {}) {
    return withLapComparison({
      ...lapEvidenceTools,
      get_track_guide: getTrackGuideTool,
      list_track_guides: listTrackGuidesTool,
      get_corner_metrics: createCornerMetricsTool(resolveLapCorners),
      get_lap_analysis: getLapAnalysisTool,
      get_compare_analysis: getCompareAnalysisTool,
      generate_lap_analysis: getGenerateLapAnalysisTool(generateLapAnalysis),
      list_laps: setupEngineerTools.listLapsTool,
      get_lap_detail: setupEngineerTools.getLapDetailTool,
      get_setup_issues: setupEngineerTools.getSetupIssuesTool,
      compare_laps: setupEngineerTools.compareLapsTool,
    }, extraTools);
  },
  setupEngineer(setupEngineerTools: SetupEngineerToolInput, extraTools: ExtraTools = {}) {
    return {
      ...extraTools,
      ...lapEvidenceTools,
      get_setup: setupEngineerTools.getSetupTool,
      get_symptoms: setupEngineerTools.getSymptomsTool,
      get_track_conditions: setupEngineerTools.getTrackConditionsTool,
      consult_lap_analyst: setupEngineerTools.consultLapAnalystTool,
      get_version_history: setupEngineerTools.getVersionHistoryTool,
      preview_change: setupEngineerTools.previewChangeTool,
      apply_changes: setupEngineerTools.applyChangesTool,
      set_lap_excluded: setupEngineerTools.setLapExcludedTool,
      update_notes: setupEngineerTools.updateNotesTool,
      record_driver_notes: setupEngineerTools.recordDriverNotesTool,
      compare_lap_consistency: setupEngineerTools.compareLapConsistencyTool,
      delete_version: setupEngineerTools.deleteVersionTool,
      undo_last_action: setupEngineerTools.undoLastActionTool,
      list_laps: setupEngineerTools.listLapsTool,
      get_lap_detail: setupEngineerTools.getLapDetailTool,
      get_setup_issues: setupEngineerTools.getSetupIssuesTool,
      compare_laps: setupEngineerTools.compareLapsTool,
    };
  },
  driverCoach(driverCoachTools: DriverCoachToolInput, extraTools: ExtraTools = {}) {
    return {
      ...extraTools,
      ...lapEvidenceTools,
      get_corner_coaching: getCornerCoachingTool,
      select_corner_action: selectCornerActionTool,
      consult_lap_analyst: driverCoachTools.consultLapAnalystTool,
      compare_lap_consistency: driverCoachTools.compareLapConsistencyTool,
      record_drill: driverCoachTools.recordDrillTool,
      set_lap_excluded: driverCoachTools.setLapExcludedTool,
      update_notes: driverCoachTools.updateNotesTool,
      record_driver_notes: driverCoachTools.recordDriverNotesTool,
      list_laps: driverCoachTools.listLapsTool,
      get_lap_detail: driverCoachTools.getLapDetailTool,
      get_setup_issues: driverCoachTools.getSetupIssuesTool,
      compare_laps: driverCoachTools.compareLapsTool,
    };
  },
  driverProfiler: lapEvidenceTools,
  liveRaceEngineer: raceEngineerLiveTools,
};
