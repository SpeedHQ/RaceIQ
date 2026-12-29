import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts/messages";
import type { WetnessBucket } from "@raceiq/shared/racing/strategy/race-time-strategy";
import type { RaceStrategyApiResult } from "../contracts";

interface PlannerMessages extends RaceStrategyMessages {
  race_plan_optimize_failed: () => string;
  race_plan_min_pit_stops: () => string;
  race_plan_max_pit_stops: () => string;
  race_plan_starting_compound: () => string;
  race_plan_starting_compound_auto: () => string;
  race_plan_error_pit_stops_invalid: () => string;
  race_plan_error_min_above_max: () => string;
  race_plan_error_max_pit_stops: () => string;
  race_plan_error_compound_conditions: () => string;
  race_plan_conditions: () => string;
  race_plan_conditions_default: () => string;
  race_plan_conditions_from_forecast: () => string;
  race_plan_condition_dry: () => string;
  race_plan_condition_damp: () => string;
  race_plan_condition_wet: () => string;
  race_plan_condition_very_wet: () => string;
  race_plan_options_title: () => string;
  race_plan_option_recommended: () => string;
  race_plan_option_fastest: () => string;
  race_plan_option_fewest_stops: () => string;
  race_plan_option_pace_not_learned: () => string;
  race_plan_option_few_laps: () => string;
  race_plan_option_not_estimated: () => string;
  race_plan_option_confidence: (inputs: { confidence: string | number }) => string;
  race_plan_option_laps: (inputs: { count: string | number }) => string;
  race_plan_option_uncertainty: (inputs: { seconds: string | number }) => string;
  race_plan_option_driving_time: (inputs: { time: string | number }) => string;
  race_plan_option_delta: (inputs: { seconds: string | number }) => string;
  race_plan_option_stop_one: () => string;
  race_plan_option_stops: (inputs: { count: string | number }) => string;
  race_plan_option_window: (inputs: { earliest: string | number; latest: string | number }) => string;
  race_plan_option_stop_lap: (inputs: { lap: string | number }) => string;
  race_plan_option_limited: () => string;
  race_plan_pit_time_measured: () => string;
  race_plan_pit_time_settings: () => string;
  race_plan_pit_total: (inputs: { time: string | number }) => string;
  race_plan_pace_evidence: () => string;
  race_plan_pace_empty: () => string;
  race_plan_pace_cell: (inputs: { compound: string | number; conditions: string | number; lap: string | number }) => string;
  race_plan_pace_backfill: (inputs: { pending: string | number }) => string;
  race_plan_pace_error: () => string;
  race_plan_pace_loading: () => string;
  race_plan_pace_confidence_measured: () => string;
  race_plan_pace_confidence_low: () => string;
  race_plan_pace_pit_measured: () => string;
  race_plan_pace_pit_settings: () => string;
  race_plan_timeline_aria: (inputs: { label: string | number }) => string;
  race_plan_timeline_stop_marker: (inputs: { lap: string | number }) => string;
  race_plan_option_select: (inputs: { label: string | number }) => string;
  race_plan_generate_retry: () => string;
}

export function plannerMessages(messages: RaceStrategyMessages): PlannerMessages {
  return messages as PlannerMessages;
}

export function optimizeErrorText(body: Extract<RaceStrategyApiResult, { ok: false }>["body"], messages: PlannerMessages): string {
  if (body?.limit === "maxPitStops") return messages.race_plan_error_max_pit_stops();
  if (body?.field === "minPitStops" && body.error?.toLowerCase().includes("minimum")) return messages.race_plan_error_min_above_max();
  return body?.error ?? messages.race_plan_optimize_failed();
}

export function conditionLabel(condition: WetnessBucket, messages: PlannerMessages): string {
  if (condition === "dry") return messages.race_plan_condition_dry();
  if (condition === "damp") return messages.race_plan_condition_damp();
  if (condition === "wet") return messages.race_plan_condition_wet();
  if (condition === "very-wet") return messages.race_plan_condition_very_wet();
  return messages.race_plan_conditions_default();
}
