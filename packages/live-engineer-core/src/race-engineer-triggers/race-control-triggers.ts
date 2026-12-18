import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { RaceEngineerTriggerDraftV1, RaceEngineerTriggerFunction } from "./contracts";
import type { PreviousValueState } from "./common";
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const draft = (eventKey: string, severity: RaceEngineerTriggerDraftV1["severity"], payload: Record<string, RaceEngineerTriggerDraftV1["payload"][string]>, evidence: readonly TelemetryVariableId[]): RaceEngineerTriggerDraftV1 => ({ eventKey, severity, payload, evidenceSemanticIds: evidence });
export const triggerPenalties: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  if (input.frame.simulator === "acc") {
    const code = input.frame.ok("race.penalty-code");
    if (!finite(code) || !Number.isInteger(code) || code < 0 || code > 21) {
      state.armed = false;
      state.previous = undefined;
      return null;
    }
    const previous = state.previous;
    state.previous = code;
    if (!state.armed) { state.armed = true; return null; }
    if (code === 0 || code === previous) return null;
    return draft("penalty-issued", "warning", { previousCode: previous as number, code }, ["race.penalty-code"]);
  }
  const current = input.frame.ok("race.penalties");
  if (!state.armed) { state.armed = true; state.previous = current; return null; }
  const previous = state.previous;
  state.previous = current;
  if (!finite(current) || !finite(previous) || current <= previous) return null;
  return draft("penalty-issued", "warning", { previous, count: current }, ["race.penalties"]);
};
const IRACING_REPAIR_FLAG = 0x00100000;
const MECHANICAL_FLAGS: Record<string, true> = { orange: true, orange_circle: true, repair: true };
const FLAG_SETTLE_MS = 500;
const URGENT_FLAGS: Record<string, true> = { red: true, black: true };
type FlagState = PreviousValueState & { candidate?: unknown; changedAt?: number; reminderAfterLap?: number };
type FlagInput = Parameters<RaceEngineerTriggerFunction<PreviousValueState>>[0];
const currentFlag = (input: FlagInput): unknown => {
  const status = input.frame.ok("race.flag-status");
  if (status !== undefined) return status;
  const sessionFlags = input.frame.ok("session.session-flags");
  // iRacing exposes the mechanical (meatball) flag only as the repair bit of SessionFlags.
  return finite(sessionFlags) ? (sessionFlags & IRACING_REPAIR_FLAG ? "repair" : "none") : undefined;
};
export const triggerFlagsMonitor: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  const s = state as FlagState;
  const current = currentFlag(input);
  if (!s.armed) { s.armed = true; s.previous = current; return null; }
  if (current === undefined) { s.candidate = undefined; s.changedAt = undefined; return null; }
  const evidence: TelemetryVariableId[] = input.frame.ok("race.flag-status") === undefined ? ["session.session-flags"] : ["race.flag-status"];
  const lap = input.frame.ok("timing.lap-number");
  const mechanical = typeof current === "string" && Object.hasOwn(MECHANICAL_FLAGS, current);
  if (Object.is(current, s.previous)) {
    s.candidate = undefined; s.changedAt = undefined;
    // Repeat the mechanical flag once on the next lap if the driver has not boxed yet.
    if (!mechanical || s.reminderAfterLap === undefined || !finite(lap) || lap <= s.reminderAfterLap || input.context.pit || input.context.formation) return null;
    s.reminderAfterLap = undefined;
    return draft("flag-change", "warning", { previous: String(current), current: String(current), reminder: true }, [...evidence, "timing.lap-number"]);
  }
  if (!Object.is(current, s.candidate)) { s.candidate = current; s.changedAt = input.sessionTimeMs; }
  if (s.changedAt === undefined || (input.sessionTimeMs - s.changedAt < FLAG_SETTLE_MS && !(typeof current === "string" && Object.hasOwn(URGENT_FLAGS, current))) || input.context.pit || input.context.formation) return null;
  const previous = s.previous;
  s.previous = current; s.candidate = undefined; s.changedAt = undefined;
  s.reminderAfterLap = mechanical && finite(lap) ? lap : undefined;
  return draft("flag-change", "warning", { previous: String(previous), current: String(current) }, evidence);
};
export const triggerOvertakingAidsMonitor: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  const { frame, context } = input;
  if (frame.simulator !== "ac-evo") return null;
  const running = frame.ok("race.is-race-on") === true;
  if (!running || frame.ok("session.session-type") !== "race" || context.pit || context.formation || context.caution || context.spectating) {
    state.armed = false;
    state.previous = undefined;
    return null;
  }
  const active = frame.ok("aero.drs-active");
  const previous = state.previous;
  state.previous = active;
  if (typeof active !== "boolean") { state.armed = false; return null; }
  if (!state.armed) { state.armed = true; return null; }
  if (active === previous) return null;
  // Evo publishes flap state, not a usable DRS-permission source.
  return draft(active ? "drs-open" : "drs-closed", "info", { active }, ["aero.drs-active"]);
};
