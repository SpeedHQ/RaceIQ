import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts/messages";
import type { OffPlanReason, PitLaneEntry, StrategyEvent, TyreVerdict } from "@raceiq/race-strategy-core/contracts/race-time-strategy";

export interface LiveStrategyMessages extends RaceStrategyMessages {
  race_plan_live_stint: (inputs: { ordinal: string | number; total: string | number }) => string;
  race_plan_live_next_stop: (inputs: { lap: string | number }) => string;
  race_plan_live_no_more_stops: () => string;
  race_plan_live_finish_lap: (inputs: { lap: string | number }) => string;
  race_finish_laps_time: (inputs: { laps: string | number }) => string;
  race_finish_laps_laps: (inputs: { laps: string | number }) => string;
  race_finish_fuel_to_finish: (inputs: { value: string | number }) => string;
  race_finish_fuel_to_add: (inputs: { value: string | number }) => string;
  race_finish_no_stop: () => string;
  race_plan_live_state_planned: () => string;
  race_plan_live_state_reanchored: () => string;
  race_plan_live_state_recalculated: () => string;
  race_plan_live_box_suggestion: (inputs: { lap: string | number; gain: string | number }) => string;
  race_plan_live_infeasible: () => string;
  race_plan_live_stop_limit: (inputs: { max: string | number }) => string;
  race_plan_live_stop_limit_unknown: () => string;
  race_plan_live_stops: (inputs: { count: string | number }) => string;
  race_plan_live_stops_with_limit: (inputs: { count: string | number; max: string | number }) => string;
  race_plan_live_replacement: (inputs: { reason: string | number; lap: string | number }) => string;
  race_plan_live_return_original: () => string;
  race_plan_live_original_plan: () => string;
  race_plan_live_recalculated_title: () => string;
  race_plan_live_adopt: () => string;
  race_plan_live_adopt_stale: () => string;
  race_plan_live_adopt_error: () => string;
  race_plan_live_adopted: () => string;
  race_plan_live_last_stop: () => string;
  race_plan_live_column_wheel: () => string;
  race_plan_live_column_tyre_change: () => string;
  race_plan_live_column_change_verdict: () => string;
  race_plan_live_column_compound: () => string;
  race_plan_live_column_compound_verdict: () => string;
  race_plan_live_tyre_changed: () => string;
  race_plan_live_tyre_not_changed: () => string;
  race_plan_live_tyre_cannot_tell: () => string;
  race_plan_live_verdict_match: () => string;
  race_plan_live_verdict_off_plan: () => string;
  race_plan_live_verdict_not_checked: () => string;
  race_plan_live_pit_entries: () => string;
  race_plan_live_pit_kind_pit_stop: () => string;
  race_plan_live_pit_kind_drive_through: () => string;
  race_plan_live_pit_kind_stop_go: () => string;
  race_plan_live_pit_lap: (inputs: { lap: string | number }) => string;
  race_plan_live_pit_stationary: (inputs: { seconds: string | number }) => string;
  race_plan_live_pit_lost: (inputs: { seconds: string | number }) => string;
  race_plan_live_pit_lost_unknown: () => string;
  race_plan_live_pit_penalty: (inputs: { seconds: string | number }) => string;
  race_plan_option_pace_not_learned: () => string;
  race_plan_option_few_laps: () => string;
  race_plan_reason_early_stop: () => string;
  race_plan_reason_late_stop: () => string;
  race_plan_reason_skipped_stop: () => string;
  race_plan_reason_extra_stop: () => string;
  race_plan_reason_tyres: () => string;
  race_plan_reason_infeasible: () => string;
  race_plan_review_title: () => string;
  race_plan_review_no_stops: () => string;
  race_plan_review_column_stop: () => string;
  race_plan_review_stop_ordinal: (inputs: { ordinal: string | number }) => string;
  race_plan_review_planned_lap: () => string;
  race_plan_review_actual_lap: () => string;
  race_plan_review_lap_delta: () => string;
  race_plan_review_service: () => string;
  race_plan_review_service_fuel: (inputs: { value: string | number }) => string;
  race_plan_review_service_energy: (inputs: { value: string | number }) => string;
  race_plan_review_service_tyres: (inputs: { wheels: string | number }) => string;
  race_plan_review_service_none: () => string;
  race_plan_review_in_lap_loss: () => string;
  race_plan_review_out_lap_loss: () => string;
  race_plan_review_stationary: () => string;
  race_plan_review_total_loss: () => string;
  race_plan_review_not_measured: () => string;
  race_plan_review_seconds: (inputs: { seconds: string | number }) => string;
  race_plan_review_replacement: (inputs: { lap: string | number; reason: string | number }) => string;
  race_plan_review_verdicts: () => string;
  strategy_damage_title: () => string;
  strategy_damage_measuring: (inputs: { count: string | number; required: string | number }) => string;
  strategy_damage_cost_per_lap: () => string;
  strategy_damage_cost_to_flag: () => string;
  strategy_damage_repair_time: () => string;
  strategy_damage_repair_unknown: () => string;
  strategy_damage_source_sim: () => string;
  strategy_damage_source_measured: () => string;
  strategy_damage_source_settings: () => string;
  strategy_damage_advice_carry: () => string;
  strategy_damage_advice_repair_at_next_stop: () => string;
  strategy_damage_advice_box_to_repair: () => string;
  strategy_events_title: () => string;
  strategy_event_pit_stop: () => string;
  strategy_event_drive_through: () => string;
  strategy_event_stop_go: () => string;
  strategy_event_off_plan: (inputs: { reason: string | number }) => string;
  strategy_event_replacement_plan_created: (inputs: { stopLap: string | number }) => string;
  strategy_event_replacement_plan_created_no_stop: () => string;
  strategy_event_replacement_plan_updated: () => string;
  strategy_event_no_feasible_plan: () => string;
  strategy_event_faster_plan_offered: (inputs: { gain: string | number }) => string;
  strategy_event_faster_plan_withdrawn: () => string;
  strategy_event_box_suggestion: (inputs: { lap: string | number; gain: string | number }) => string;
  strategy_event_plan_adopted: () => string;
  strategy_event_plan_switched: () => string;
  strategy_event_auto_plan_ready: () => string;
  strategy_event_strategy_pending: () => string;
  race_plan_auto_badge: () => string;
  race_plan_auto_waiting_laps: () => string;
  race_plan_auto_waiting_race_length: () => string;
  race_plan_auto_waiting_capacity: () => string;
  race_plan_auto_provisional: (inputs: { laps: string | number }) => string;
  race_plan_auto_keep: () => string;
  race_plan_auto_choose: () => string;
  race_plan_auto_kept: () => string;
  race_plan_auto_keep_stale: () => string;
  race_plan_auto_keep_failed: () => string;
  race_plan_auto_disabled: () => string;
  race_plan_auto_open_settings: () => string;
  race_plan_auto_unavailable_not_race: () => string;
  race_plan_auto_unavailable_game: () => string;
  race_plan_auto_failed_no_feasible: () => string;
  race_plan_auto_failed_limit: () => string;
  race_plan_auto_failed_limits_invalid: () => string;
  strategy_event_stop_limit_exceeded: (inputs: { stops: string | number }) => string;
  strategy_event_damage_detected: () => string;
  strategy_event_damage_measured: (inputs: { cost: string | number }) => string;
  strategy_event_repair_advice: (inputs: { advice: string | number }) => string;
  strategy_event_damage_repaired: () => string;
  strategy_event_conditions_changed: (inputs: { from: string | number; to: string | number }) => string;
  strategy_event_forecast_changed: () => string;
  race_plan_created_live: () => string;
  race_plan_created_live_detail: (inputs: { lap: string | number }) => string;
}

export function liveMessages(messages: RaceStrategyMessages): LiveStrategyMessages {
  return messages as LiveStrategyMessages;
}

export function executionStateText(active: "planned" | "re-anchored" | "recalculated", m: LiveStrategyMessages): string {
  if (active === "re-anchored") return m.race_plan_live_state_reanchored();
  if (active === "recalculated") return m.race_plan_live_state_recalculated();
  return m.race_plan_live_state_planned();
}

export function offPlanReasonText(reason: OffPlanReason, m: LiveStrategyMessages): string {
  if (reason === "early-stop") return m.race_plan_reason_early_stop();
  if (reason === "late-stop") return m.race_plan_reason_late_stop();
  if (reason === "skipped-stop") return m.race_plan_reason_skipped_stop();
  if (reason === "extra-stop") return m.race_plan_reason_extra_stop();
  if (reason === "tyres") return m.race_plan_reason_tyres();
  return m.race_plan_reason_infeasible();
}

export function verdictText(verdict: TyreVerdict["change"], m: LiveStrategyMessages): string {
  if (verdict === "match") return m.race_plan_live_verdict_match();
  if (verdict === "off-plan") return m.race_plan_live_verdict_off_plan();
  return m.race_plan_live_verdict_not_checked();
}

export function tyreChangeText(changed: boolean | null, m: LiveStrategyMessages): string {
  if (changed === true) return m.race_plan_live_tyre_changed();
  if (changed === false) return m.race_plan_live_tyre_not_changed();
  return m.race_plan_live_tyre_cannot_tell();
}

export function pitEntryKindText(kind: PitLaneEntry["kind"], m: LiveStrategyMessages): string {
  if (kind === "drive-through") return m.race_plan_live_pit_kind_drive_through();
  if (kind === "stop-go") return m.race_plan_live_pit_kind_stop_go();
  return m.race_plan_live_pit_kind_pit_stop();
}

export function damageAdviceText(advice: "carry" | "repair-at-next-stop" | "box-to-repair", m: LiveStrategyMessages): string {
  if (advice === "repair-at-next-stop") return m.strategy_damage_advice_repair_at_next_stop();
  if (advice === "box-to-repair") return m.strategy_damage_advice_box_to_repair();
  return m.strategy_damage_advice_carry();
}

function payloadNumber(payload: StrategyEvent["payload"], key: string): number | null {
  const value = payload[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function payloadText(payload: StrategyEvent["payload"], key: string): string {
  const value = payload[key];
  return value == null ? "" : String(value);
}

function seconds(payload: StrategyEvent["payload"], key: string): string {
  return (payloadNumber(payload, key) ?? 0).toFixed(1);
}

export function strategyEventText(event: StrategyEvent, m: LiveStrategyMessages): string {
  const { payload } = event;
  switch (event.eventKey) {
    case "pit-stop": return m.strategy_event_pit_stop();
    case "drive-through": return m.strategy_event_drive_through();
    case "stop-go": return m.strategy_event_stop_go();
    case "off-plan": return m.strategy_event_off_plan({ reason: offPlanReasonText(payloadText(payload, "reason") as OffPlanReason, m) });
    case "replacement-plan-created": {
      const stopLap = payloadNumber(payload, "nextStopLap");
      return stopLap == null ? m.strategy_event_replacement_plan_created_no_stop() : m.strategy_event_replacement_plan_created({ stopLap });
    }
    case "replacement-plan-updated": return m.strategy_event_replacement_plan_updated();
    case "no-feasible-plan": return m.strategy_event_no_feasible_plan();
    case "faster-plan-offered": return m.strategy_event_faster_plan_offered({ gain: seconds(payload, "gainSeconds") });
    case "faster-plan-withdrawn": return m.strategy_event_faster_plan_withdrawn();
    case "box-suggestion": return m.strategy_event_box_suggestion({ lap: payloadNumber(payload, "boxLap") ?? event.lap, gain: seconds(payload, "gainSeconds") });
    case "plan-adopted": return m.strategy_event_plan_adopted();
    case "plan-switched": return m.strategy_event_plan_switched();
    case "auto-plan-ready": return m.strategy_event_auto_plan_ready();
    case "strategy-pending": return m.strategy_event_strategy_pending();
    case "stop-limit-exceeded": return m.strategy_event_stop_limit_exceeded({ stops: payloadNumber(payload, "stopsMade") ?? 0 });
    case "damage-detected": return m.strategy_event_damage_detected();
    case "damage-measured": return m.strategy_event_damage_measured({ cost: seconds(payload, "costSecondsPerLap") });
    case "repair-advice": return m.strategy_event_repair_advice({ advice: damageAdviceText(payloadText(payload, "advice") as "carry" | "repair-at-next-stop" | "box-to-repair", m) });
    case "damage-repaired": return m.strategy_event_damage_repaired();
    case "conditions-changed": return m.strategy_event_conditions_changed({ from: payloadText(payload, "from"), to: payloadText(payload, "to") });
    case "forecast-changed": return m.strategy_event_forecast_changed();
  }
}
