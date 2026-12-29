import type {
  CauseCategory, CauseId, EvidenceFinding, EvidenceId, NoIntentReason, SetupDirection, SideEffectId, SkipReason, SymptomTreeKind,
} from "@raceiq/shared/racing/tuning/causes";
import { m } from "@raceiq/client-platform/messages";

export const CATEGORY_LABELS: Record<CauseCategory, () => string> = {
  mechanical: m.causes_category_mechanical,
  aero: m.causes_category_aero,
  tyre: m.causes_category_tyre,
  brake: m.causes_category_brake,
  hybrid: m.causes_category_hybrid,
  driver: m.causes_category_driver,
};

export const SYMPTOM_LABELS: Record<SymptomTreeKind, () => string> = {
  "entry-understeer": m.causes_symptom_entry_understeer,
  "entry-oversteer": m.causes_symptom_entry_oversteer,
  "mid-understeer": m.causes_symptom_mid_understeer,
  "mid-oversteer": m.causes_symptom_mid_oversteer,
  "fast-understeer": m.causes_symptom_fast_understeer,
  "fast-oversteer": m.causes_symptom_fast_oversteer,
  "power-understeer": m.causes_symptom_power_understeer,
  "exit-oversteer": m.causes_symptom_exit_oversteer,
  "exit-wheelspin": m.causes_symptom_exit_wheelspin,
  "front-lockup": m.causes_symptom_front_lockup,
  "bump-instability": m.causes_symptom_bump_instability,
  "pressure-high": m.causes_symptom_pressure_high,
  "tyres-cold": m.causes_symptom_tyres_cold,
  "energy-shortfall": m.causes_symptom_energy_shortfall,
};

export const CAUSE_LABELS: Record<CauseId, () => string> = {
  "front-mechanical": m.causes_cause_front_mechanical,
  "rear-mechanical": m.causes_cause_rear_mechanical,
  "aero-balance-rearward": m.causes_cause_aero_balance_rearward,
  "aero-balance-forward": m.causes_cause_aero_balance_forward,
  "brake-bias-forward": m.causes_cause_brake_bias_forward,
  "brake-bias-rearward": m.causes_cause_brake_bias_rearward,
  "brake-pressure-high": m.causes_cause_brake_pressure_high,
  "diff-preload-high": m.causes_cause_diff_preload_high,
  "diff-preload-low": m.causes_cause_diff_preload_low,
  "ride-height-low": m.causes_cause_ride_height_low,
  "damping-soft": m.causes_cause_damping_soft,
  "cold-pressure-high": m.causes_cause_cold_pressure_high,
  "tyre-overheating": m.causes_cause_tyre_overheating,
  "tyre-warm-up": m.causes_cause_tyre_warm_up,
  "tyre-energy-low": m.causes_cause_tyre_energy_low,
  "hybrid-rear-regen": m.causes_cause_hybrid_rear_regen,
  "hybrid-front-regen": m.causes_cause_hybrid_front_regen,
  "hybrid-front-deploy": m.causes_cause_hybrid_front_deploy,
  "energy-allocation-low": m.causes_cause_energy_allocation_low,
  "energy-use-high": m.causes_cause_energy_use_high,
  "driver-entry-speed": m.causes_cause_driver_entry_speed,
  "driver-brake-release": m.causes_cause_driver_brake_release,
  "driver-throttle": m.causes_cause_driver_throttle,
  "driver-kerb": m.causes_cause_driver_kerb,
};

export const EVIDENCE_LABELS: Record<EvidenceId, () => string> = {
  symptom: m.causes_evidence_symptom,
  "speed-spread": m.causes_evidence_speed_spread,
  "stint-spread": m.causes_evidence_stint_spread,
  "lockup-steering": m.causes_evidence_lockup_steering,
  "brake-overlap": m.causes_evidence_brake_overlap,
  "throttle-onset": m.causes_evidence_throttle_onset,
  "throttle-rate": m.causes_evidence_throttle_rate,
  "rear-slip-split": m.causes_evidence_rear_slip_split,
  "entry-speed": m.causes_evidence_entry_speed,
  "axle-temperature": m.causes_evidence_axle_temperature,
  "pressure-gain": m.causes_evidence_pressure_gain,
  "bottoming-axle": m.causes_evidence_bottoming_axle,
  "damper-range": m.causes_evidence_damper_range,
  "kerb-contact": m.causes_evidence_kerb_contact,
  "regen-power": m.causes_evidence_regen_power,
  "deploy-torque": m.causes_evidence_deploy_torque,
  "energy-use": m.causes_evidence_energy_use,
};

export const FINDING_LABELS: Record<EvidenceFinding, () => string> = {
  present: m.causes_finding_present,
  "fast-only": m.causes_finding_fast_only,
  "slow-only": m.causes_finding_slow_only,
  "all-speeds": m.causes_finding_all_speeds,
  "early-only": m.causes_finding_early_only,
  "late-only": m.causes_finding_late_only,
  "whole-stint": m.causes_finding_whole_stint,
  "trail-braking-only": m.causes_finding_trail_braking_only,
  "straight-line-only": m.causes_finding_straight_line_only,
  both: m.causes_finding_both,
  high: m.causes_finding_high,
  low: m.causes_finding_low,
  cold: m.causes_finding_cold,
  hot: m.causes_finding_hot,
  "one-wheel": m.causes_finding_one_wheel,
  "both-wheels": m.causes_finding_both_wheels,
};

export const SKIP_LABELS: Record<SkipReason, () => string> = {
  "channel-unavailable": m.causes_skip_channel_unavailable,
  "not-enough-corners": m.causes_skip_not_enough_corners,
  "not-enough-laps": m.causes_skip_not_enough_laps,
  mixed: m.causes_skip_mixed,
  "target-unknown": m.causes_skip_target_unknown,
};

export const EFFECT_LABELS: Record<SideEffectId, () => string> = {
  "less-rear-stability-braking": m.causes_effect_less_rear_stability_braking,
  "less-front-braking": m.causes_effect_less_front_braking,
  "slower-steering-response": m.causes_effect_slower_steering_response,
  "less-rear-response": m.causes_effect_less_rear_response,
  "less-high-speed-stability": m.causes_effect_less_high_speed_stability,
  "less-top-speed": m.causes_effect_less_top_speed,
  "more-high-speed-understeer": m.causes_effect_more_high_speed_understeer,
  "more-exit-oversteer": m.causes_effect_more_exit_oversteer,
  "more-entry-understeer": m.causes_effect_more_entry_understeer,
  "longer-braking": m.causes_effect_longer_braking,
  "harsher-over-kerbs": m.causes_effect_harsher_over_kerbs,
  "slower-warm-up": m.causes_effect_slower_warm_up,
};

export const NO_INTENT_LABELS: Record<NoIntentReason, () => string> = {
  "not-proposed": m.causes_not_proposed,
  "opposite-direction": m.causes_opposite_direction,
  "game-not-supported": m.causes_game_not_supported,
};

export const DIRECTION_LABELS: Record<SetupDirection, () => string> = {
  increase: m.causes_direction_increase,
  decrease: m.causes_direction_decrease,
};

export const MAGNITUDE_LABELS: Record<"small" | "medium" | "large", () => string> = {
  small: m.causes_magnitude_small,
  medium: m.causes_magnitude_medium,
  large: m.causes_magnitude_large,
};
