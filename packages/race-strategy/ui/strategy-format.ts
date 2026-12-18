import { classifyRacePlanWeather } from "@raceiq/race-strategy-core/contracts/race-plan-evidence";
import type { MetricRate, StintSummary } from "@raceiq/shared/racing/live/strategy";
import { useMemo } from "react";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts/messages";
import type { RacePlannerFuelUnit } from "@raceiq/race-strategy-core/contracts/race-planner-state";
import { useRaceStrategyHost } from "./host";

const pad = (value: number, width: number) => String(value).padStart(width, "0");

export function fuelValueText(value: number | null, unit: RacePlannerFuelUnit, m: RaceStrategyMessages): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (unit === "L") return `${value.toFixed(1)} ${m.race_plan_unit_litres()}`;
  if (unit === "tankFraction") return `${(value * 100).toFixed(1)}${m.race_plan_unit_percent()}`;
  return `${value.toFixed(0)} ${m.race_plan_unit_percent()}`;
}

export function formatLapSeconds(seconds: number): string {
  if (!Number.isFinite(seconds)) return "—";
  const totalMs = Math.round(Math.abs(seconds) * 1000);
  const minutes = Math.floor(totalMs / 60000);
  const rest = totalMs - minutes * 60000;
  return `${seconds < 0 ? "-" : ""}${minutes}:${pad(Math.floor(rest / 1000), 2)}.${pad(rest % 1000, 3)}`;
}

export function parseLapTime(text: string): number | null {
  const value = text.trim();
  const clock = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(value);
  if (clock) {
    const secondsPart = Number(clock[2]);
    if (secondsPart >= 60) return null;
    const total = Number(clock[1]) * 60 + secondsPart;
    return total > 0 ? total : null;
  }
  if (!/^\d+(?:\.\d+)?$/.test(value)) return null;
  const total = Number(value);
  return Number.isFinite(total) && total > 0 ? total : null;
}

export function formatSessionClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 3600)}:${pad(Math.floor(total / 60) % 60, 2)}:${pad(total % 60, 2)}`;
}

const compoundMessages: Partial<Record<string, Extract<keyof RaceStrategyMessages, `strategy_compound_${string}`>>> = {
  default: "strategy_compound_default",
  soft: "strategy_compound_soft",
  medium: "strategy_compound_medium",
  hard: "strategy_compound_hard",
  inter: "strategy_compound_inter",
  intermediate: "strategy_compound_inter",
  wet: "strategy_compound_wet",
  wet_compound: "strategy_compound_wet",
  dry: "strategy_compound_dry",
  dry_compound: "strategy_compound_dry",
  stock: "strategy_compound_stock",
  street: "strategy_compound_street",
  sport: "strategy_compound_sport",
  drag: "strategy_compound_drag",
};

type CompoundLabelMessages = Pick<RaceStrategyMessages, "strategy_unknown" | Extract<keyof RaceStrategyMessages, `strategy_compound_${string}`>>;

/** Localized compound name; unrecognized native names are game-facing text and shown as reported. */
export function compoundLabel(compound: string | null, m: CompoundLabelMessages): string {
  if (compound == null || compound.trim() === "") return m.strategy_unknown();
  const key = compoundMessages[compound.trim().toLowerCase()];
  return key ? m[key]() : compound;
}

export function setupText(setupKey: string | null, m: RaceStrategyMessages): string {
  return setupKey == null || setupKey === "unknown-setup-key" ? m.strategy_setup_uncertain() : m.strategy_setup_recorded();
}

export function useStrategyFormat() {
  const { m } = useRaceStrategyHost();
  return useMemo(() => {
const reasonLabels: Record<string, () => string> = {
  unsupported: m.strategy_reason_unsupported,
  "unsupported-tire-wear-rate": m.strategy_reason_unsupported,
  missing: m.strategy_reason_missing,
  "fuel-unavailable": m.strategy_reason_missing,
  "tire-wear-unavailable": m.strategy_reason_missing,
  invalid: m.strategy_reason_invalid,
  "invalid-lap": m.strategy_reason_invalid,
  "insufficient-endpoints": m.strategy_reason_invalid,
  service: m.strategy_reason_service,
  "service-boundary": m.strategy_reason_service,
  "fuel-reset-or-refill": m.strategy_reason_service,
  "tire-reset-or-replacement": m.strategy_reason_service,
  refill: m.strategy_reason_service,
  "tire-replacement": m.strategy_reason_service,
  "pit-visit": m.strategy_reason_service,
  inlap: m.strategy_reason_service,
  outlap: m.strategy_reason_service,
  discontinuous: m.strategy_reason_discontinuous,
  "discontinuous-lap": m.strategy_reason_discontinuous,
  "timebase-discontinuity": m.strategy_reason_discontinuous,
  "source-gap": m.strategy_reason_discontinuous,
  history: m.strategy_reason_history,
  "no-compatible-history": m.strategy_reason_history,
  "history-refresh-pending": m.strategy_refresh_pending,
  "no-current-samples": m.strategy_gathering,
  "history-disabled": m.strategy_gathering,
  context: m.strategy_reason_context,
  "configuration-change": m.strategy_reason_context,
  "unknown-setup-key": m.strategy_setup_uncertain,
  "unknown-tire-compound": () => `${m.strategy_compounds()}: ${m.strategy_unknown()}`,
  "unknown-fuel-semantic-version": () => `${m.strategy_fuel_semantics()}: ${m.strategy_unknown()}`,
  "unknown-tire-semantic-version": () => `${m.strategy_tire_semantics()}: ${m.strategy_unknown()}`,
  "session-start": m.strategy_reason_start,
  "session-end": m.strategy_reason_end,
  "session-ended": m.strategy_reason_end,
  "recording-ended": m.strategy_reason_end,
  recovered: m.strategy_reason_recovered,
  "process-restart": m.strategy_reason_recovered,
};

function strategyReasonText(reason: string | null | undefined): string {
  return reason ? reasonLabels[reason]?.() ?? m.strategy_reason_other() : m.strategy_unavailable();
}

function strategyRateText(rate: MetricRate): string {
  if (rate.value == null) return strategyReasonText(rate.unavailableReason);
  return rate.unit === "L/lap"
    ? m.strategy_rate_litres({ value: rate.value.toFixed(2) })
    : m.strategy_rate_points({ value: (rate.value * 100).toFixed(2) });
}

function strategyFuelUsedText(value: number | null, unit: "L" | "tankFraction"): string {
  if (value == null) return m.strategy_unavailable();
  return unit === "L"
    ? m.strategy_amount_litres({ value: value.toFixed(2) })
    : m.strategy_amount_points({ value: (value * 100).toFixed(2) });
}
    function weatherText(value: string | null | undefined): string {
      const category = classifyRacePlanWeather(value ?? null);
      if (category === "dry") return m.race_plan_weather_dry();
      return category === "wet" ? m.race_plan_weather_wet() : m.strategy_unknown();
    }

    function stintStatusText(status: StintSummary["status"]): string {
      if (status === "active") return m.strategy_status_active();
      return status === "completed" ? m.strategy_status_completed() : m.strategy_status_interrupted();
    }

    return { strategyReasonText, strategyRateText, strategyFuelUsedText, weatherText, stintStatusText };
  }, [m]);
}
