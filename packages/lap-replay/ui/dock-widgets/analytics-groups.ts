import { formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import { m } from "@raceiq/client-platform/messages";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import type { WindowStats } from "../spectate-analytics";
import { analyticsWidgetTitles } from "./catalog";
import { formatEnergy } from "./readings";

export type Units = ReturnType<typeof useUnits>;
type Format = (value: number) => string;
/** `max` fixes the bar scale (shares); otherwise bars scale to the row's largest value across the lap. `signed` bars grow from the centre. */
export type Row = { id: string; label: string; read: (stats: WindowStats) => number | null | undefined; format: Format; difference?: Format; max?: number; signed?: boolean };
/** Stacked groups draw their rows as segments of one bar per lap; `colors` maps row id to segment colour. */
export type Group = { id: string; title: string; rows: Row[]; colors?: Record<string, string> };

// Sign follows the rounded text so values that round to zero read "0", never "+0" or "-0".
export const signed = (rounded: number | string) => {
  const text = String(rounded);
  const number = Number.parseFloat(text);
  return number > 0 ? `+${text}` : number === 0 ? text.replace("-", "") : text;
};

const seconds: Format = (value) => `${value.toFixed(2)} s`;
export const percent: Format = (value) => `${Math.round(value * 100)}%`;
const signedPercent: Format = (value) => `${signed(Math.round(value * 100))}%`;
const metres: Format = (value) => `${Math.round(value)} m`;
export const count: Format = (value) => String(Math.round(value));
const signedCount: Format = (value) => `${signed(Math.round(value))}`;
const energyDifference: Format = (value) => signed(formatEnergy(value));

/** The row's value in one section, or null when the lap did not record it there. */
export const rowValue = (stats: WindowStats | undefined, row: Row) => {
  const raw = stats ? row.read(stats) : null;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
};

export function analyticsGroups(units: Units): Group[] {
  const speed: Format = (value) => `${Math.round(units.speed(value))} ${units.speedLabel}`;
  const temperature: Format = (value) => `${Math.round(units.temp(value))} ${units.tempLabel}`;
  const temperatureDifference: Format = (value) => {
    const converted = units.temperatureUnit === "F" ? value * 9 / 5 : value;
    return `${signed(converted.toFixed(1))} ${units.tempLabel}`;
  };
  const titles = analyticsWidgetTitles(m);
  return [
    { id: "grip", title: titles.grip, rows: [
      { id: "peak-g", label: m.spectate_analytics_peak_g(), read: (s) => s.grip?.peakG, format: (value) => `${value.toFixed(2)} g`, difference: (value) => `${signed(value.toFixed(2))} g` },
      { id: "envelope", label: m.spectate_analytics_envelope(), read: (s) => s.grip?.usage, format: percent, difference: signedPercent, max: 1 },
    ] },
    { id: "braking", title: titles.braking, rows: [
      { id: "brake-point", label: m.spectate_analytics_brake_point(), read: (s) => s.braking?.point, format: metres, difference: (value) => `${signed(Math.round(value))} m` },
      { id: "peak-pressure", label: m.spectate_analytics_peak_pressure(), read: (s) => s.braking?.peak, format: percent, difference: signedPercent, max: 1 },
      { id: "release", label: m.spectate_analytics_release(), read: (s) => s.braking?.release, format: seconds, difference: formatSignedSeconds },
    ] },
    { id: "throttle", title: titles.throttle, rows: [
      { id: "full-throttle", label: m.spectate_analytics_full_throttle(), read: (s) => s.throttle?.pickup, format: seconds, difference: formatSignedSeconds },
      { id: "partial", label: m.spectate_analytics_partial(), read: (s) => s.throttle?.partial, format: percent, difference: signedPercent, max: 1 },
    ] },
    { id: "phases", title: titles.phases, colors: { entry: "var(--ch-brake)", mid: "var(--ch-steer)", exit: "var(--ch-throttle)" }, rows: [
      { id: "entry", label: m.spectate_analytics_entry(), read: (s) => s.phases?.entry, format: seconds, difference: formatSignedSeconds },
      { id: "mid", label: m.spectate_analytics_mid(), read: (s) => s.phases?.mid, format: seconds, difference: formatSignedSeconds },
      { id: "exit", label: m.spectate_analytics_exit(), read: (s) => s.phases?.exit, format: seconds, difference: formatSignedSeconds },
    ] },
    { id: "apex", title: titles.apex, rows: [
      { id: "min-speed", label: m.spectate_analytics_min_speed(), read: (s) => s.apex?.speed, format: speed, difference: (value) => `${signed(Math.round(units.speed(value)))} ${units.speedLabel}` },
      { id: "apex-position", label: m.spectate_analytics_position(), read: (s) => s.apex?.at, format: metres, difference: (value) => `${signed(Math.round(value))} m` },
    ] },
    { id: "coasting", title: titles.coasting, rows: [
      { id: "coast-time", label: m.label_time(), read: (s) => s.coasting?.time, format: seconds, difference: formatSignedSeconds },
      { id: "coast-distance", label: m.recap_distance(), read: (s) => s.coasting?.distance, format: metres, difference: (value) => `${signed(Math.round(value))} m` },
    ] },
    { id: "shifts", title: titles.shifts, rows: [
      { id: "upshifts", label: m.spectate_analytics_upshifts(), read: (s) => s.shifts?.count, format: count, difference: signedCount },
      { id: "shift-rpm", label: m.spectate_analytics_shift_rpm(), read: (s) => s.shifts?.meanFraction, format: percent, difference: signedPercent, max: 1 },
      { id: "early", label: m.spectate_analytics_early(), read: (s) => s.shifts?.early, format: count, difference: signedCount },
      { id: "limiter", label: m.spectate_analytics_limiter(), read: (s) => s.shifts?.limiter, format: count, difference: signedCount },
    ] },
    { id: "handling", title: titles.handling, colors: { understeer: "var(--balance-positive)", neutral: "var(--balance-neutral)", oversteer: "var(--balance-negative)" }, rows: [
      { id: "understeer", label: m.dynamics_state_understeer(), read: (s) => s.balance?.understeer, format: percent, difference: signedPercent },
      { id: "neutral", label: m.dynamics_state_neutral(), read: (s) => s.balance?.neutral, format: percent, difference: signedPercent },
      { id: "oversteer", label: m.dynamics_state_oversteer(), read: (s) => s.balance?.oversteer, format: percent, difference: signedPercent },
    ] },
    { id: "slip", title: titles.slip, rows: [
      { id: "lockups", label: m.spectate_analytics_lockups(), read: (s) => s.slip?.lockups, format: count, difference: signedCount },
      { id: "wheelspin", label: m.spectate_analytics_wheelspin(), read: (s) => s.slip?.wheelspin, format: count, difference: signedCount },
      { id: "brake-bias", label: m.accsetup_brake_bias(), read: (s) => s.slip?.brakeBias, format: (value) => `${value.toFixed(1)}%`, difference: (value) => `${signed(value.toFixed(1))}%`, max: 100 },
    ] },
    { id: "ers", title: titles.ers, rows: [
      { id: "deployed", label: m.analyse_deployed(), read: (s) => s.ers?.deployed, format: formatEnergy, difference: energyDifference },
      { id: "harvested", label: m.analyse_harvested(), read: (s) => s.ers?.harvested, format: formatEnergy, difference: energyDifference },
      { id: "store", label: m.spectate_analytics_store(), read: (s) => s.ers && s.ers.storeStart !== null && s.ers.storeEnd !== null ? s.ers.storeEnd - s.ers.storeStart : null, format: energyDifference, difference: energyDifference, signed: true },
    ] },
    { id: "tires", title: titles.tires, rows: [
      { id: "front-temp", label: m.tune_position_front(), read: (s) => s.tires?.front, format: temperature, difference: temperatureDifference },
      { id: "rear-temp", label: m.tune_position_rear(), read: (s) => s.tires?.rear, format: temperature, difference: temperatureDifference },
      { id: "front-spread", label: m.spectate_analytics_spread_front(), read: (s) => s.tires?.frontSpread, format: temperatureDifference, difference: temperatureDifference, signed: true },
      { id: "rear-spread", label: m.spectate_analytics_spread_rear(), read: (s) => s.tires?.rearSpread, format: temperatureDifference, difference: temperatureDifference, signed: true },
    ] },
  ];
}
