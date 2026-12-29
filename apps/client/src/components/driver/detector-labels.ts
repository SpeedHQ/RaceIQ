import * as m from "@raceiq/client-platform/messages";

const WHEEL_FAMILIES: Record<string, () => string> = {
  "susp-overload": m.driver_fault_susp_overload,
  "tire-overheat": m.driver_fault_tire_overheat,
  "tire-core-overheat": m.driver_fault_tire_core_overheat,
  "tire-surface-edge-imbalance": m.driver_fault_tire_surface_edge_imbalance,
  "tire-surface-pressure-shape": m.driver_fault_tire_surface_pressure_shape,
  "tire-lockup": m.driver_fault_tire_lockup,
  "tire-spin": m.driver_fault_tire_spin,
  "tire-rapid-pressure-loss": m.driver_fault_tire_rapid_pressure_loss,
};

const DETECTORS: Record<string, () => string> = {
  "susp-imbalance": m.driver_fault_susp_imbalance,
  "tire-wear-imbalance": m.driver_fault_tire_wear_imbalance,
  "tire-temp-split": m.driver_fault_tire_temp_split,
  "tire-pressure-imbalance": m.driver_fault_tire_pressure_imbalance,
  "driving-abs-activation": m.driver_fault_driving_abs_activation,
  "driving-traction-control-activation": m.driver_fault_driving_traction_control_activation,
  "driving-unused-drs": m.driver_fault_driving_unused_drs,
  "driving-delayed-throttle-pickup": m.driver_fault_driving_delayed_throttle_pickup,
  "driving-brake-traction-loss": m.driver_fault_driving_brake_traction_loss,
  "driving-rev-limiter": m.driver_fault_driving_rev_limiter,
  "driving-coasting": m.driver_fault_driving_coasting,
  "driving-trail-brake": m.driver_fault_driving_trail_brake,
  "driving-counter-steer": m.driver_fault_driving_counter_steer,
  "driving-early-braking": m.driver_fault_driving_early_braking,
  "driving-over-slowing": m.driver_fault_driving_over_slowing,
  "driving-throttle-traction-loss": m.driver_fault_driving_throttle_traction_loss,
  "driving-early-throttle": m.driver_fault_driving_early_throttle,
  "driving-binary-throttle": m.driver_fault_driving_binary_throttle,
  "driving-brake-drag": m.driver_fault_driving_brake_drag,
  "driving-downshift-over-rev": m.driver_fault_driving_downshift_over_rev,
  "driving-late-braking-overshoot": m.driver_fault_driving_late_braking_overshoot,
  "driving-understeer-scrub": m.driver_fault_driving_understeer_scrub,
  "driving-oversteer-slide": m.driver_fault_driving_oversteer_slide,
  "driving-steering-sawing": m.driver_fault_driving_steering_sawing,
  "driving-throttle-micro-lifts": m.driver_fault_driving_throttle_micro_lifts,
  "driving-kerb-riding": m.driver_fault_driving_kerb_riding,
  "driving-wheels-off-track": m.driver_fault_driving_wheels_off_track,
  "driving-wheels-off-track-partial": m.driver_fault_driving_wheels_off_track_partial,
  "driving-low-pedal-window": m.driver_fault_driving_low_pedal_window,
  "mech-fuel": m.driver_fault_mech_fuel,
  "mech-peak-power": m.driver_fault_mech_peak_power,
  "mech-boost-anomaly": m.driver_fault_mech_boost_anomaly,
  "mech-ers-depletion": m.driver_fault_mech_ers_depletion,
};

const WHEELS: Record<string, () => string> = {
  FL: m.driver_wheel_fl,
  FR: m.driver_wheel_fr,
  RL: m.driver_wheel_rl,
  RR: m.driver_wheel_rr,
};

export function detectorLabel(id: string): string {
  const [, family = "", wheel = ""] = /^(.*)-(FL|FR|RL|RR)$/.exec(id) ?? [];
  const familyLabel = WHEEL_FAMILIES[family];
  if (familyLabel) return m.driver_fault_wheel({ fault: familyLabel(), wheel: WHEELS[wheel]() });
  return DETECTORS[id]?.() ?? m.driver_fault_unknown();
}
