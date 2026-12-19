import type { GameId } from "@raceiq/shared/games/ids";
import type { RaceEngineerEventFamily } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import { GAME_CALLOUTS, GAME_EVENT_ORDER } from "../callouts/games";
import { CALLOUTS, type AnyHandler, type CalloutEventId, type FamilyEventOrder } from "../callouts/types";
import type { RaceEngineerTriggerDraftV1, RaceEngineerTriggerFunction } from "./contracts";
import type { PreviousValueState } from "./common";

type FrameHandler = Extract<AnyHandler, { kind: "frame" }>;
type RadarEventHandler = Extract<AnyHandler, { kind: "radar" }>;

const FAMILY_ORDER: FamilyEventOrder = {
  Timings: ["gap-trend", "battle-ahead", "hazard", "incident"],
  LapCounter: ["race-start", "final-lap", "lap-count"],
};

const EVENTS_BY_FAMILY: Partial<Record<RaceEngineerEventFamily, readonly CalloutEventId[]>> = (() => {
  const grouped: Partial<Record<RaceEngineerEventFamily, CalloutEventId[]>> = {};
  for (const event of Object.keys(CALLOUTS) as CalloutEventId[]) (grouped[CALLOUTS[event].family] ??= []).push(event);
  return grouped;
})();

const eventsFor = (game: GameId, family: RaceEngineerEventFamily): readonly CalloutEventId[] =>
  GAME_EVENT_ORDER[game]?.[family] ?? FAMILY_ORDER[family] ?? EVENTS_BY_FAMILY[family] ?? [];

interface SupportedHandlers { frame: readonly FrameHandler[]; radar: readonly RadarEventHandler[] }
const supportedCache = new Map<string, SupportedHandlers>();

export const supportedHandlers = (game: GameId, family: RaceEngineerEventFamily): SupportedHandlers => {
  const key = `${game}/${family}`;
  const cached = supportedCache.get(key);
  if (cached !== undefined) return cached;
  const frame: FrameHandler[] = [];
  const radar: RadarEventHandler[] = [];
  const cells = GAME_CALLOUTS[game] as Readonly<Record<CalloutEventId, { status: string; handler?: AnyHandler }>>;
  for (const event of eventsFor(game, family)) {
    const cell = cells[event];
    if (cell.status !== "supported" || cell.handler === undefined) continue;
    if (cell.handler.kind === "frame") frame.push(cell.handler);
    else {
      radar.push(cell.handler);
      if (cell.handler.frame) frame.push(cell.handler.frame);
    }
  }
  const built = { frame, radar };
  supportedCache.set(key, built);
  return built;
};

type DraftPayload = RaceEngineerTriggerDraftV1["payload"];
type DraftSeverity = RaceEngineerTriggerDraftV1["severity"];
type DraftEvidence = RaceEngineerTriggerDraftV1["evidenceSemanticIds"];
type DraftEmit = (variant: string, payload: DraftPayload, severity: DraftSeverity, evidence: DraftEvidence, subjectId?: string) => void;

interface FamilyDispatch {
  readonly game: GameId;
  readonly handlers: readonly FrameHandler[];
  readonly states: unknown[];
  readonly drafts: RaceEngineerTriggerDraftV1[];
  readonly emit: DraftEmit;
}

const createDispatch = (family: RaceEngineerEventFamily, game: GameId): FamilyDispatch => {
  const handlers = supportedHandlers(game, family).frame;
  const drafts: RaceEngineerTriggerDraftV1[] = [];
  return {
    game,
    handlers,
    states: handlers.map((handler) => handler.createState()),
    drafts,
    emit: (variant, payload, severity, evidenceSemanticIds, subjectId) => {
      drafts.push(subjectId === undefined
        ? { eventKey: variant, severity, payload, evidenceSemanticIds }
        : { eventKey: variant, severity, subjectId, payload, evidenceSemanticIds });
    },
  };
};

export const familyTrigger = (family: RaceEngineerEventFamily): RaceEngineerTriggerFunction<PreviousValueState> => (input, state) => {
  const game = input.context.simulator;
  let dispatch = state.previous as FamilyDispatch | undefined;
  if (dispatch === undefined || dispatch.game !== game) {
    dispatch = createDispatch(family, game);
    state.previous = dispatch;
  }
  const { handlers, states, drafts, emit } = dispatch;
  drafts.length = 0;
  for (let index = 0; index < handlers.length; index += 1) handlers[index]!.run(input as never, states[index], emit as never);
  return drafts.length === 0 ? null : drafts.length === 1 ? drafts[0]! : drafts.slice();
};
