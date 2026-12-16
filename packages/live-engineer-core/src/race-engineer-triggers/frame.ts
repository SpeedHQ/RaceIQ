import type { GameId } from "@raceiq/shared/games/ids";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type { RaceEngineerTriggerContextV1 } from "./contracts";
import { CAUTION_SEMANTIC_IDS, isCautionStatus, isPitStatus } from "./status";

const boolish = (value: unknown): boolean => typeof value === "boolean" ? value : typeof value === "number" ? value !== 0 : typeof value === "string" && ["true", "active", "caution", "yellow", "red", "pit"].includes(value.toLowerCase());

export const buildSemanticSlots = (ids: readonly string[]): Readonly<Record<string, number>> => {
  const slots: Record<string, number> = {};
  for (let index = 0; index < ids.length; index += 1) slots[ids[index]!] = index;
  return slots;
};

export class RaceEngineerTriggerFrame {
  readonly simulator: GameId;
  readonly sessionId: string;
  readonly streamId: string;
  readonly sequence: number;
  private readonly slots: Readonly<Record<string, number>>;
  readonly source: LiveResolvedSemanticFrame;
  constructor(source: LiveResolvedSemanticFrame, slots: Readonly<Record<string, number>> = buildSemanticSlots(source.ids)) {
    this.source = source;
    this.simulator = source.simulator;
    this.sessionId = String(source.sessionId ?? "");
    this.streamId = source.streamId;
    this.sequence = source.sequence;
    this.slots = slots;
  }
  resolved<T = unknown>(id: string): ResolvedValue<T> | undefined { const slot = this.slots[id]; return slot === undefined ? undefined : this.source.values[slot] as ResolvedValue<T>; }
  ok<T = unknown>(id: string): T | undefined { const value = this.resolved<T>(id); return value?.state === "ok" && value.freshness === "fresh" ? value.value ?? undefined : undefined; }
  // fallow-ignore-next-line unused-class-member -- used by trigger modules
  hasFresh(id: string): boolean { const value = this.resolved(id); return value?.state === "ok" && value.freshness === "fresh"; }
  context(): RaceEngineerTriggerContextV1 {
    const phase = this.ok<unknown>("session.session-state");
    const pit = isPitStatus(this.ok("race.pit-status")) || boolish(this.ok("race.on-pit-road"));
    return { simulator: this.simulator, sessionActive: phase !== undefined && phase !== 0, formation: phase === 2 || phase === 3 || phase === 4, caution: CAUTION_SEMANTIC_IDS.some((id) => { const value = this.resolved(id); return value?.state === "ok" && isCautionStatus(id, value.value); }), pit, spectating: boolish(this.ok("session.is-spectating")) };
  }
}
