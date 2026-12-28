import type { ReactNode } from "react";
import { m } from "@raceiq/client-platform/messages";
import type { AnalyticsWidget } from "./catalog";
import { count, percent, signed, type Units } from "./analytics-groups";
import { formatEnergy, type LiveReading } from "./readings";

/** `wide` rows stack the laps at the row's end instead of using the value columns. */
export interface LiveRow { id: string; label: string; read: (reading: LiveReading) => ReactNode; wide?: boolean }

/** What a widget reads at the cursor itself, above its section stats. */
export function liveRows(widget: AnalyticsWidget, units: Units): LiveRow[] {
  const speed = (value: number) => `${Math.round(units.speed(value))} ${units.speedLabel}`;
  const temperature = (value: number) => `${Math.round(units.temp(value))} ${units.tempLabel}`;
  const yesNo = (value: boolean) => value ? m.common_yes() : m.common_no();
  const phases = { entry: m.spectate_analytics_entry(), mid: m.spectate_analytics_mid(), exit: m.spectate_analytics_exit() };
  const balances = { understeer: m.dynamics_state_understeer(), neutral: m.dynamics_state_neutral(), oversteer: m.dynamics_state_oversteer() };
  const ersModes = { deploy: m.spectate_live_deploying(), harvest: m.spectate_live_harvesting(), idle: m.spectate_live_idle() };
  const slipLabels = ["FL", "FR", "RL", "RR"];
  const map = <T,>(value: T | null, format: (value: T) => string) => value === null ? null : format(value);
  switch (widget) {
    case "grip": return [
      { id: "combined-g", label: m.spectate_live_combined_g(), read: (r) => map(r.combinedG, (v) => `${v.toFixed(2)} g`) },
      { id: "grip-used", label: m.spectate_live_grip_used(), read: (r) => map(r.gripUsage, percent) },
    ];
    case "braking": return [
      { id: "brake", label: m.chart_brake(), read: (r) => map(r.brake, percent) },
      { id: "to-brake-point", label: m.spectate_live_to_brake_point(), read: (r) => map(r.toBrakePoint, (v) => `${signed(Math.round(v))} m`) },
    ];
    case "throttle": return [{ id: "throttle", label: m.chart_throttle(), read: (r) => map(r.throttle, percent) }];
    case "phases": return [{ id: "phase", label: m.spectate_live_phase(), read: (r) => map(r.phase, (v) => phases[v]) }];
    case "apex": return [
      { id: "speed", label: m.label_speed(), read: (r) => map(r.speed, speed) },
      { id: "to-apex", label: m.spectate_live_to_apex(), read: (r) => map(r.toApex, (v) => `${signed(Math.round(v))} m`) },
    ];
    case "coasting": return [{ id: "coasting", label: m.spectate_live_coasting(), read: (r) => map(r.coasting, yesNo) }];
    case "shifts": return [
      { id: "gear", label: m.dataguide_gear(), read: (r) => map(r.gear, count) },
      { id: "rpm", label: m.spectate_live_rpm(), read: (r) => map(r.rpmFraction, percent) },
    ];
    case "handling": return [{ id: "balance", label: m.spectate_live_balance(), read: (r) => map(r.balance, (v) => balances[v]) }];
    case "slip": return [{ id: "slip", label: m.spectate_live_slip(), wide: true, read: (r) => r.slip === null ? null : (
      <span className="flex gap-1.5 whitespace-nowrap">{r.slip.map((value, wheel) => <span key={wheel}><span className="text-app-text-muted">{slipLabels[wheel]}</span> {value.toFixed(2)}</span>)}</span>
    ) }];
    case "ers": return [
      { id: "store", label: m.spectate_live_battery(), read: (r) => map(r.ersStore, formatEnergy) },
      { id: "mode", label: m.spectate_live_ers_mode(), read: (r) => map(r.ersMode, (v) => ersModes[v]) },
    ];
    case "tires": return [
      { id: "front", label: m.tune_position_front(), read: (r) => map(r.tireFront, temperature) },
      { id: "rear", label: m.tune_position_rear(), read: (r) => map(r.tireRear, temperature) },
    ];
    default: return [];
  }
}
