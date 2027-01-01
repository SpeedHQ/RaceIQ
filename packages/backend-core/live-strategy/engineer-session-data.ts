import type { GameId } from "@raceiq/shared/games/ids";
import { ENGINEER_DATA_MAX_OTHER_NAMES, ENGINEER_DATA_MAX_VALUES, type EngineerSessionData, type EngineerToolArgs, type EngineerToolResult } from "@raceiq/shared/racing/live/engineer-questions";
import type { TelemetryVariableDefinition } from "@raceiq/shared/telemetry/catalog/contracts";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { isSemanticMappedForGame } from "@raceiq/shared/telemetry/catalog/query";
import { lmuSourceTimestamp, lmuTelemetryTimestamp } from "@raceiq/shared/telemetry/lmu-source-time";
import type { CompiledTelemetryResolver, ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { ScreenPenalty, ScreenStandings } from "@raceiq/shared/telemetry/live/screen-standings";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import { readRaceField, resolveCar, type RaceField } from "./gap-lap-history";
import { normaliseLabel } from "./segment-lap-history";

const MAX_TOPICS = 3;
const MAX_CACHED_RESOLVERS = 8;
const MAX_ARRAY_ITEMS = 20;
const MAX_CANDIDATES = ENGINEER_DATA_MAX_VALUES + ENGINEER_DATA_MAX_OTHER_NAMES;

type NativeValues = Readonly<Record<string, unknown>>;
type SessionValue = EngineerSessionData["values"][number];

const ID_NUMBER = /(^|[.-])(driver|user|account|club|division|team|session|league|series|season|subsession)-(id|uid)$/;
export const isPrivateChannel = (id: string): boolean => id.startsWith("diagnostics.") || ID_NUMBER.test(id);

const isPerCar = ({ id, structuredSchema }: TelemetryVariableDefinition): boolean =>
  /\.competitor[.-]/.test(id) || structuredSchema?.indices.some((index) => index.id === "competitor-index" || index.id === "grid-index") === true;

/** Spoken words, in singular form, whose catalog word differs. */
const SPOKEN_WORDS: Readonly<Record<string, readonly string[]>> = {
  tyre: ["tire"],
  rubber: ["tire"],
  temp: ["temperature"],
  water: ["water", "coolant"],
  coolant: ["coolant", "water"],
  throttle: ["throttle", "accel"],
  accelerator: ["accel"],
  steering: ["steering", "steer"],
  rev: ["rpm"],
  psi: ["pressure"],
  rain: ["rain", "precipitation", "wetness"],
  wet: ["wet", "wetness"],
  tc: ["tc", "traction"],
  battery: ["battery", "ers", "hybrid"],
};
const FILLER = new Set("a an the my our his her their is are was what whats how much many of for in on at to and car current currently now right".split(" "));

const singular = (word: string): string => word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
const wordsOf = (text: string): string[] => normaliseLabel(text).split(" ").filter(Boolean).map(singular);
const meaningsOf = (word: string): readonly string[] => SPOKEN_WORDS[word] ?? [word];

interface CatalogEntry {
  variable: TelemetryVariableDefinition;
  topic: string;
  idWords: ReadonlySet<string>;
  labelWords: ReadonlySet<string>;
  perCar: boolean;
}

const ENTRIES: readonly CatalogEntry[] = TELEMETRY_CATALOG.variables.filter(({ id }) => !isPrivateChannel(id)).map((variable) => ({
  variable,
  topic: singular(variable.id.slice(0, variable.id.indexOf("."))),
  idWords: new Set(wordsOf(variable.id)),
  labelWords: new Set(wordsOf(variable.label)),
  perCar: isPerCar(variable),
}));
const TOPICS = [...new Set(ENTRIES.map(({ topic }) => topic))];

function wordScore({ idWords, labelWords }: CatalogEntry, word: string): number {
  let best = 0;
  for (const meaning of meaningsOf(word)) {
    if (idWords.has(meaning)) return 4;
    if (labelWords.has(meaning)) best = 3;
    else if (best < 2 && meaning.length >= 4 && [...idWords].some((known) => known.startsWith(meaning))) best = 2;
  }
  return best;
}

interface WordMatches { entries: CatalogEntry[]; matchedWords: number }

function rankByWords(entries: readonly CatalogEntry[], search: string, hasTarget: boolean): WordMatches {
  const all = wordsOf(search);
  const meaningful = all.filter((word) => !FILLER.has(word));
  const words = meaningful.length > 0 ? meaningful : all;
  const ranked = entries.map((entry) => {
    const scores = words.map((word) => wordScore(entry, word));
    const setupPenalty = entry.topic === "setup" && !words.includes("setup") ? 1 : 0;
    const rivalPenalty = entry.perCar && !hasTarget ? 1.5 : 0;
    return {
      entry,
      matched: scores.filter((score) => score > 0).length,
      score: scores.reduce((sum, score) => sum + score, 0) - entry.idWords.size / 4 - setupPenalty - rivalPenalty,
    };
  });
  const most = ranked.reduce((count, { matched }) => Math.max(count, matched), 0);
  if (most === 0 || most < words.length / 2) return { entries: [], matchedWords: 0 };
  return { entries: ranked.filter(({ matched }) => matched === most).sort((a, b) => b.score - a.score).map(({ entry }) => entry), matchedWords: most };
}

/** Compiling plans every mapping, so repeated questions reuse the newest few. */
const resolvers = new Map<string, CompiledTelemetryResolver>();
function resolverFor(gameId: GameId, ids: readonly string[]): CompiledTelemetryResolver {
  const key = `${gameId}:${ids.toSorted().join()}`;
  const resolver = resolvers.get(key) ?? compileTelemetryResolver({ simulator: gameId, requested: ids.map((semanticId) => ({ semanticId })) });
  resolvers.delete(key);
  resolvers.set(key, resolver);
  if (resolvers.size > MAX_CACHED_RESOLVERS) resolvers.delete(resolvers.keys().next().value!);
  return resolver;
}

function resolveAll(packet: TelemetryPacket, nativeValues: NativeValues | undefined, ids: readonly string[]): ResolvedValue<unknown>[] {
  const resolver = resolverFor(packet.gameId, ids);
  const isLmu = packet.gameId === "lmu";
  const native = nativeValues ? { packet, nativeValues } as unknown as TelemetryPacket : packet;
  const timestamp = (isLmu ? lmuTelemetryTimestamp(packet) : undefined) ?? { domain: "session" as const, milliseconds: packet.TimestampMS };
  const view = resolver.createFrameView(native, { timestamp, updateSequence: 0n }, undefined, isLmu ? lmuSourceTimestamp : undefined);
  return ids.map((id) => view.resolveValue(resolver.slot(id)));
}

/** Row of a car in a per-car array. Each game indexes its arrays differently. */
function carRow({ f1, acc, lmu, lmuContext, iracing }: TelemetryPacket, source: string, carId: string): number {
  if (f1) return f1.grid.findIndex(({ carIndex }, index) => String(carIndex ?? index) === carId);
  if (source.startsWith("acc.broadcast")) return acc?.broadcastCarIndex?.indexOf(Number(carId)) ?? -1;
  if (source.startsWith("lmu.")) return lmu?.competitorCarIndex?.indexOf(Number(carId.split("/")[0])) ?? -1;
  if (source.startsWith("LMU.")) return lmuContext?.competitors?.findIndex(({ vehicleId, incarnation }) => `${vehicleId}/${incarnation}` === carId) ?? -1;
  if (source.startsWith("iracing.competitor")) return iracing?.competitorCarIndex?.indexOf(Number(carId)) ?? -1;
  return iracing ? Number(carId) : -1;
}

function unitOf({ canonicalUnit, games }: TelemetryVariableDefinition, gameId: GameId, resolved: string | null): string | null {
  const unit = resolved || canonicalUnit;
  if (unit === "unitless") return null;
  if (unit !== "game-native") return unit || null;
  const link = games[gameId];
  return link.kind === "unavailable" ? null : link.nativeUnit || null;
}

/** The catalog lists these as %, but both games send 0 to 1. */
const FRACTIONAL_BRAKE_BIAS: ReadonlySet<GameId> = new Set<GameId>(["acc", "ac-evo"]);
const SETUP_TEXT = "SessionInfo.CarSetup.";

/** iRacing writes setup values as text with the driver's own units, such as "54.5%", which numeric mappings reject. */
function setupTextFor(variable: TelemetryVariableDefinition, gameId: GameId, nativeValues: NativeValues | undefined): string | Record<string, string> | null {
  const mapping = variable.games[gameId];
  if (!nativeValues || !mapping || mapping.kind === "unavailable") return null;
  const found: [string, string][] = [];
  for (const source of Object.values(mapping.sources).flat()) {
    const key = source.slice(source.indexOf(".") + 1);
    const text = key.startsWith(SETUP_TEXT) ? nativeValues[key] : undefined;
    if (typeof text === "string") found.push([key.slice(SETUP_TEXT.length), text]);
  }
  if (found.length === 0) return null;
  return found.length === 1 ? found[0]![1] : Object.fromEntries(found);
}

type RawValue = { value: unknown; state: string; unit: string | null };

function carValue(name: string, resolved: ResolvedValue<unknown>, packet: TelemetryPacket, carId: string | null): RawValue {
  const own = packet.lmuContext?.competitors?.find(({ vehicleId, incarnation }) => `${vehicleId}/${incarnation}` === carId)?.channels[name];
  if (own) return own;
  const { value, state, unit, provenance } = resolved;
  const isListed = carId !== null && Array.isArray(value);
  return { value: isListed ? value[carRow(packet, provenance.sourceChannel ?? "", carId)] : null, state, unit };
}

const labelled = (value: unknown, ordering: TelemetryVariableDefinition["ordering"]): unknown =>
  Array.isArray(value) && ordering?.length === value.length ? Object.fromEntries(value.map((item, index) => [ordering[index]!, item])) : value;

function valueFor({ variable, perCar }: CatalogEntry, resolved: ResolvedValue<unknown>, packet: TelemetryPacket, nativeValues: NativeValues | undefined, carId: string | null): SessionValue {
  const { id: name, ordering } = variable;
  const setupText = setupTextFor(variable, packet.gameId, nativeValues);
  if (setupText !== null) return { name, unit: null, state: "ok", value: setupText };
  const { value: raw, state, unit } = perCar ? carValue(name, resolved, packet, carId) : resolved;
  let value = (perCar ? raw : labelled(raw, ordering)) ?? null;
  if (name === "brakes.brake-bias" && FRACTIONAL_BRAKE_BIAS.has(packet.gameId) && typeof value === "number") value *= 100;
  return { name, unit: unitOf(variable, packet.gameId, unit), state: value === null && state === "ok" ? "missing" : state, value };
}

const unavailable = (reason: string): EngineerToolResult<never> => ({ status: "unavailable", reason });

interface Scope { gameId: GameId; hasTarget: boolean }
interface SessionSource {
  packet: TelemetryPacket;
  nativeValues: NativeValues | undefined;
  gapTrend?: LiveGapTrendData | null;
  standings?: ScreenStandings | null;
}
type SessionQuery = EngineerToolArgs["get_session_data"];
interface Selection { entries: readonly CatalogEntry[]; limitations: string[] }

const isProvided = ({ variable }: CatalogEntry, { gameId }: Scope): boolean => isSemanticMappedForGame(variable.id, gameId);
const isForCar = ({ perCar }: CatalogEntry, { hasTarget }: Scope): boolean => perCar || !hasTarget;
const notReported = ({ variable }: CatalogEntry): string => `This game does not report ${variable.label}.`;
const onlyOwnCar = ({ variable }: CatalogEntry): string => `${variable.label} is only known for the player's own car.`;

function entriesByName(names: readonly string[], scope: Scope): Selection {
  const entries: CatalogEntry[] = [];
  const limitations: string[] = [];
  for (const name of names) {
    const entry = ENTRIES.find(({ variable }) => variable.id === name.trim().toLowerCase());
    if (!entry) limitations.push(`No value is called "${name}".`);
    else if (!isProvided(entry, scope)) limitations.push(notReported(entry));
    else if (!isForCar(entry, scope)) limitations.push(onlyOwnCar(entry));
    else entries.push(entry);
  }
  return { entries, limitations };
}

function matchTopics(names: readonly string[]): { wanted: ReadonlySet<string>; limitations: string[] } {
  const wanted = new Set<string>();
  const limitations: string[] = [];
  for (const name of names) {
    const meanings = wordsOf(name).flatMap(meaningsOf);
    const topic = TOPICS.find((known) => meanings.includes(known));
    if (topic) wanted.add(topic);
    else limitations.push(`No topic is called "${name}". Topics: ${TOPICS.join(", ")}.`);
  }
  return { wanted, limitations };
}

function entriesBySearch(inTopic: readonly CatalogEntry[], usable: readonly CatalogEntry[], search: string, scope: Scope): Selection {
  const matches = rankByWords(usable, search, scope.hasTarget);
  const anywhere = rankByWords(inTopic, search, scope.hasTarget);
  // A partial match, such as tyre temperature for "water temp", must not stand in for a value the game lacks.
  if (matches.matchedWords > 0 && matches.matchedWords === anywhere.matchedWords) return { entries: matches.entries, limitations: [] };
  const [elsewhere] = anywhere.entries;
  if (!elsewhere) return { entries: [], limitations: [`No value matches "${search}".`] };
  return { entries: [], limitations: [isProvided(elsewhere, scope) ? onlyOwnCar(elsewhere) : notReported(elsewhere)] };
}

function entriesByTopic(names: readonly string[], search: string, scope: Scope): Selection {
  const { wanted, limitations } = matchTopics(names);
  const inTopic = ENTRIES.filter(({ topic }) => wanted.size === 0 || wanted.has(topic));
  const usable = inTopic.filter((entry) => isProvided(entry, scope) && isForCar(entry, scope));
  if (search.trim()) {
    const found = entriesBySearch(inTopic, usable, search, scope);
    return { entries: found.entries, limitations: [...limitations, ...found.limitations] };
  }
  return { entries: wanted.size > 0 ? usable.toSorted((a, b) => Number(a.perCar) - Number(b.perCar)) : [], limitations };
}

/** Shortens long lists in place and says which ones. */
function shortenLists(values: readonly SessionValue[]): string[] {
  const limitations: string[] = [];
  for (const entry of values) {
    if (!Array.isArray(entry.value) || entry.value.length <= MAX_ARRAY_ITEMS) continue;
    limitations.push(`${entry.name} shows ${MAX_ARRAY_ITEMS} of ${entry.value.length} items.`);
    entry.value = entry.value.slice(0, MAX_ARRAY_ITEMS);
  }
  return limitations;
}

const BOARD_PENALTIES = "race.standings.penalties";
const PENALTIES_SHOWN_ONLY = "Penalties are only known for the cars shown on the in-game standings.";

function penaltyText(penalty: ScreenPenalty): string {
  if (penalty.kind === "time") return `${penalty.seconds} s`;
  return penalty.kind === "distance" ? "has a penalty" : "drive-through";
}

/** Null unless the board is readable and the question is about penalties. */
function boardPenalties(field: RaceField, carId: string | null, asked: string): SessionValue | null {
  if (!field.standings || !/penalt/i.test(asked)) return null;
  const cars = field.cars.filter(({ id }) => carId === null || id === carId);
  const value = cars.flatMap(({ name, position, isPlayer, board }) => {
    const penalty = isPlayer ? field.standings!.playerPenalty : board?.penalty;
    return penalty ? [{ car: isPlayer ? "player" : name, position, side: board?.side ?? null, penalty: penaltyText(penalty) }] : [];
  });
  return { name: BOARD_PENALTIES, unit: null, state: "ok", value };
}

function selectEntries({ topics = [], channels = [], search = "" }: SessionQuery, hasPenalties: boolean, scope: Scope): Selection {
  const names = hasPenalties ? channels.filter((name) => name !== BOARD_PENALTIES) : channels;
  const named = entriesByName(names.slice(0, ENGINEER_DATA_MAX_VALUES), scope);
  const related = entriesByTopic(topics.slice(0, MAX_TOPICS), search, scope);
  return { entries: [...new Set([...named.entries, ...related.entries])], limitations: [...named.limitations, ...related.limitations] };
}

/** The values to answer with, known ones first, and what is missing from them. */
function readValues({ packet, nativeValues }: SessionSource, entries: readonly CatalogEntry[], penalties: SessionValue | null, carId: string | null): { data: EngineerSessionData; limitations: string[] } {
  const candidates = entries.slice(0, MAX_CANDIDATES);
  const resolved = resolveAll(packet, nativeValues, candidates.map(({ variable }) => variable.id));
  const values = candidates.map((entry, index) => valueFor(entry, resolved[index]!, packet, nativeValues, carId));
  const ranked = [...(penalties ? [penalties] : []), ...values.filter(({ value }) => value !== null), ...values.filter(({ value }) => value === null)];
  const shown = ranked.slice(0, ENGINEER_DATA_MAX_VALUES);
  const limitations = penalties ? [PENALTIES_SHOWN_ONLY] : [];
  if (entries.length > MAX_CANDIDATES) limitations.push(`${entries.length - MAX_CANDIDATES} more values match and are not listed.`);
  if (shown.some(({ name, value }) => value === null && name.startsWith("setup."))) limitations.push("The game does not report every setup value while driving.");
  limitations.push(...shortenLists(shown));
  return { data: { values: shown, otherNames: ranked.slice(ENGINEER_DATA_MAX_VALUES).map(({ name }) => name) }, limitations };
}

/** Any value the game reports now, found by topic, exact name or spoken words. */
export function readSessionData(source: SessionSource, query: SessionQuery, lastDiscussedCarId: string | null): EngineerToolResult<EngineerSessionData> {
  const { packet, nativeValues, gapTrend = null, standings = null } = source;
  const { topics = [], channels = [], search = "", target } = query;
  if (topics.length === 0 && channels.length === 0 && !search.trim()) return unavailable("Name a topic, a value or a search term.");
  const field = readRaceField(packet, nativeValues, gapTrend, standings);
  const hasTarget = target !== undefined && target.trim() !== "";
  let carId = field.player?.id ?? null;
  if (hasTarget) {
    const found = resolveCar(field, target, lastDiscussedCarId);
    if (found.status !== "ok") return found;
    carId = found.car.id;
  }

  const penalties = boardPenalties(field, hasTarget ? carId : null, [...topics, ...channels, search].join(" "));
  const { entries, limitations } = selectEntries(query, penalties !== null, { gameId: packet.gameId, hasTarget });
  if (entries.length > 0) {
    const found = readValues(source, entries, penalties, carId);
    return { status: "ok", asOfLap: packet.LapNumber, limitations: [...limitations, ...found.limitations], data: found.data };
  }
  if (penalties) return { status: "ok", asOfLap: packet.LapNumber, limitations: [PENALTIES_SHOWN_ONLY], data: { values: [penalties], otherNames: [] } };
  return unavailable(limitations.join(" ") || "This game reports nothing for that.");
}
