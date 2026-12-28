import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { SOURCE_IDS } from "./sources";
import { CALLOUTS, CALLOUT_AREAS, type CalloutArea, type CalloutEventId, type AnyHandler, type Cell, type NoDataCell, type NotBuiltCell, type NotBuiltReason } from "./types";

export interface TelemetryCatalogView {
  readonly variables: readonly { readonly id: string; readonly games: Readonly<Record<string, { readonly kind: string }>> }[];
}

export type MatrixStatus = "supported" | "partial" | "no-data" | "not-built";

export type MatrixVariant =
  | { status: "supported" }
  | { status: "no-data"; missing: string[] }
  | { status: "not-built"; reasonCode: NotBuiltReason; why: string };

export type MatrixCell =
  | {
      status: "supported" | "partial";
      source: string;
      method: string;
      requires: string[];
      readiness: string[];
      optional: string[];
      variants: Record<string, MatrixVariant>;
    }
  | { status: "no-data"; method: string; missing: string[] }
  | { status: "not-built"; reasonCode: NotBuiltReason; why: string };

export interface MatrixEvent {
  id: string;
  description: string;
  family: string;
  group: CalloutArea;
  games: Record<string, MatrixCell>;
}

export interface CalloutMatrix {
  format: 1;
  events: MatrixEvent[];
}

type GameCalloutMap = Readonly<Record<GameId, Readonly<Record<CalloutEventId, Cell<any, any>>>>>;

const RADAR_METHOD = {
  "native-side": "native left/right reading",
  positions: "competitor positions around the player's car",
} as const;

const sorted = (ids: Iterable<string>): string[] => [...new Set(ids)].sort();

const groupOf = (event: CalloutEventId): CalloutArea =>
  (Object.keys(CALLOUT_AREAS) as CalloutArea[]).find((area) => (CALLOUT_AREAS[area] as readonly CalloutEventId[]).includes(event))!;

const availableIdsByGame = (catalog: TelemetryCatalogView): Map<string, Set<string>> => {
  const byGame = new Map<string, Set<string>>();
  for (const game of KNOWN_GAME_IDS) {
    byGame.set(game, new Set(catalog.variables.filter((variable) => variable.games[game]?.kind !== "unavailable").map((variable) => variable.id)));
  }
  return byGame;
};

const sourceIds = (event: CalloutEventId, game: GameId): readonly string[] | null => {
  const source = CALLOUTS[event].source;
  return source === "frame" ? [] : SOURCE_IDS[source][game];
};

const describe = (handler: AnyHandler, event: CalloutEventId, game: GameId) => {
  const fromSource = sourceIds(event, game);
  if (handler.kind === "radar") {
    return { method: RADAR_METHOD[handler.mode], requires: sorted(fromSource ?? []), readiness: [] as string[], optional: [] as string[] };
  }
  return {
    method: handler.method,
    requires: sorted([...handler.requires, ...(fromSource ?? [])]),
    readiness: sorted(handler.readiness),
    optional: sorted(handler.optional),
  };
};

const missingFor = (handler: AnyHandler, event: CalloutEventId, game: GameId, available: ReadonlySet<string>): string[] => {
  const gate = handler.kind === "radar" ? [] : [...handler.requires, ...handler.readiness];
  const missing = gate.filter((id) => !available.has(id));
  if (sourceIds(event, game) === null) missing.push(`${CALLOUTS[event].source} source`);
  return sorted(missing);
};

const variantCell = (
  event: CalloutEventId,
  game: GameId,
  variant: string,
  rest: NotBuiltCell | NoDataCell<any, any, any> | undefined,
  emitted: ReadonlySet<string>,
  available: ReadonlySet<string>,
): MatrixVariant => {
  if (emitted.has(variant)) return { status: "supported" };
  if (rest === undefined) throw new Error(`${game} ${event} has no cell for variant ${variant}`);
  if (rest.status === "not-built") return { status: "not-built", reasonCode: rest.reasonCode, why: rest.why };
  return { status: "no-data", missing: missingFor(rest.handler, event, game, available) };
};

const sourceOf = (event: CalloutEventId): "frame" | "radar" | "trigger" => {
  const source = CALLOUTS[event].source;
  return source === "frame" || source === "radar" ? source : "trigger";
};

const variantCells = (event: CalloutEventId, game: GameId, cell: Extract<Cell<any, any>, { handler: unknown; rest: unknown }>, available: ReadonlySet<string>): Record<string, MatrixVariant> => {
  const emitted = new Set<string>([...cell.handler.emits, ...(cell.handler.kind === "radar" ? cell.handler.frame?.emits ?? [] : [])]);
  const variants: Record<string, MatrixVariant> = {};
  for (const variant of Object.keys(CALLOUTS[event].variants)) {
    variants[variant] = variantCell(event, game, variant, cell.rest[variant], emitted, available);
  }
  return variants;
};

const buildCell = (event: CalloutEventId, game: GameId, cell: Cell<any, any>, available: ReadonlySet<string>): MatrixCell => {
  if (cell.status === "not-built") return { status: "not-built", reasonCode: cell.reasonCode, why: cell.why };
  const described = describe(cell.handler, event, game);
  if (cell.status === "no-data") {
    return { status: "no-data", method: described.method, missing: missingFor(cell.handler, event, game, available) };
  }
  const variants = variantCells(event, game, cell, available);
  return {
    status: Object.values(variants).every((variant) => variant.status === "supported") ? "supported" : "partial",
    source: sourceOf(event),
    ...described,
    variants,
  };
};

export function buildMatrix(gameCallouts: GameCalloutMap, telemetryCatalog: TelemetryCatalogView): CalloutMatrix {
  const available = availableIdsByGame(telemetryCatalog);
  const events = (Object.keys(CALLOUTS) as CalloutEventId[]).sort().map((event): MatrixEvent => {
    const games: Record<string, MatrixCell> = {};
    for (const game of KNOWN_GAME_IDS) games[game] = buildCell(event, game, gameCallouts[game][event], available.get(game)!);
    return { id: event, description: CALLOUTS[event].description, family: CALLOUTS[event].family, group: groupOf(event), games };
  });
  return { format: 1, events };
}
