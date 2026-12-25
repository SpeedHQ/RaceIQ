import type { GameId } from "@raceiq/shared/games/ids";
import { ENGINEER_DATA_MAX_OTHER_NAMES, ENGINEER_DATA_MAX_VALUES, type EngineerSessionData, type EngineerToolArgs, type EngineerToolResult } from "@raceiq/shared/racing/live/engineer-questions";
import type { TelemetryVariableDefinition } from "@raceiq/shared/telemetry/catalog/contracts";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { isSemanticMappedForGame } from "@raceiq/shared/telemetry/catalog/query";
import { lmuSourceTimestamp, lmuTelemetryTimestamp } from "@raceiq/shared/telemetry/lmu-source-time";
import type { CompiledTelemetryResolver, ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import { readRaceField, resolveCar } from "./gap-lap-history";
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

function rankByWords(entries: readonly CatalogEntry[], search: string, hasTarget: boolean): CatalogEntry[] {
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
  if (most === 0 || most < words.length / 2) return [];
  return ranked.filter(({ matched }) => matched === most).sort((a, b) => b.score - a.score).map(({ entry }) => entry);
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

function valueFor({ variable, perCar }: CatalogEntry, resolved: ResolvedValue<unknown>, packet: TelemetryPacket, nativeValues: NativeValues | undefined, carId: string | null): SessionValue {
  const { id: name, ordering } = variable;
  const setupText = setupTextFor(variable, packet.gameId, nativeValues);
  if (setupText !== null) return { name, unit: null, state: "ok", value: setupText };
  let { value, state, unit }: { value: unknown; state: string; unit: string | null } = resolved;
  if (perCar) {
    const own = packet.lmuContext?.competitors?.find(({ vehicleId, incarnation }) => `${vehicleId}/${incarnation}` === carId)?.channels[name];
    if (own) ({ value, state, unit } = own);
    else value = carId !== null && Array.isArray(value) ? value[carRow(packet, resolved.provenance.sourceChannel ?? "", carId)] : null;
  } else if (Array.isArray(value) && ordering?.length === value.length) {
    value = Object.fromEntries(value.map((item, index) => [ordering[index]!, item]));
  }
  value ??= null;
  return { name, unit: unitOf(variable, packet.gameId, unit), state: value === null && state === "ok" ? "missing" : state, value };
}

const unavailable = (reason: string): EngineerToolResult<never> => ({ status: "unavailable", reason });

/** Any value the game reports now, found by topic, exact name or spoken words. */
export function readSessionData(
  { packet, nativeValues }: { packet: TelemetryPacket; nativeValues: NativeValues | undefined },
  { topics = [], channels = [], search = "", target }: EngineerToolArgs["get_session_data"],
  lastDiscussedCarId: string | null,
): EngineerToolResult<EngineerSessionData> {
  if (topics.length === 0 && channels.length === 0 && !search.trim()) return unavailable("Name a topic, a value or a search term.");
  const field = readRaceField(packet, nativeValues);
  const hasTarget = target !== undefined && target.trim() !== "";
  let carId = field.player?.id ?? null;
  if (hasTarget) {
    const found = resolveCar(field, target, lastDiscussedCarId);
    if (found.status !== "ok") return found;
    carId = found.car.id;
  }

  const limitations: string[] = [];
  const isProvided = ({ variable }: CatalogEntry): boolean => isSemanticMappedForGame(variable.id, packet.gameId);
  const isForCar = ({ perCar }: CatalogEntry): boolean => perCar || !hasTarget;
  const selected = new Set<CatalogEntry>();
  for (const name of channels.slice(0, ENGINEER_DATA_MAX_VALUES)) {
    const entry = ENTRIES.find(({ variable }) => variable.id === name.trim().toLowerCase());
    if (!entry) limitations.push(`No value is called "${name}".`);
    else if (!isProvided(entry)) limitations.push(`This game does not report ${entry.variable.label}.`);
    else if (!isForCar(entry)) limitations.push(`${entry.variable.label} is only known for the player's own car.`);
    else selected.add(entry);
  }

  const wantedTopics = new Set<string>();
  for (const name of topics.slice(0, MAX_TOPICS)) {
    const meanings = wordsOf(name).flatMap(meaningsOf);
    const topic = TOPICS.find((known) => meanings.includes(known));
    if (topic) wantedTopics.add(topic);
    else limitations.push(`No topic is called "${name}". Topics: ${TOPICS.join(", ")}.`);
  }
  const inTopic = ENTRIES.filter(({ topic }) => wantedTopics.size === 0 || wantedTopics.has(topic));
  const usable = inTopic.filter((entry) => isProvided(entry) && isForCar(entry));
  if (search.trim()) {
    const matches = rankByWords(usable, search, hasTarget);
    for (const entry of matches) selected.add(entry);
    if (matches.length === 0) {
      const [elsewhere] = rankByWords(inTopic, search, hasTarget);
      if (!elsewhere) limitations.push(`No value matches "${search}".`);
      else limitations.push(isProvided(elsewhere) ? `${elsewhere.variable.label} is only known for the player's own car.` : `This game does not report ${elsewhere.variable.label}.`);
    }
  } else if (wantedTopics.size > 0) {
    for (const entry of usable.toSorted((a, b) => Number(a.perCar) - Number(b.perCar))) selected.add(entry);
  }
  if (selected.size === 0) return unavailable(limitations.join(" ") || "This game reports nothing for that.");

  const candidates = [...selected].slice(0, MAX_CANDIDATES);
  const resolved = resolveAll(packet, nativeValues, candidates.map(({ variable }) => variable.id));
  const values = candidates.map((entry, index) => valueFor(entry, resolved[index]!, packet, nativeValues, carId));
  const ranked = [...values.filter(({ value }) => value !== null), ...values.filter(({ value }) => value === null)];
  const shown = ranked.slice(0, ENGINEER_DATA_MAX_VALUES);
  if (selected.size > MAX_CANDIDATES) limitations.push(`${selected.size - MAX_CANDIDATES} more values match and are not listed.`);
  if (shown.some(({ name, value }) => value === null && name.startsWith("setup."))) limitations.push("The game does not report every setup value while driving.");
  for (const entry of shown) {
    if (!Array.isArray(entry.value) || entry.value.length <= MAX_ARRAY_ITEMS) continue;
    limitations.push(`${entry.name} shows ${MAX_ARRAY_ITEMS} of ${entry.value.length} items.`);
    entry.value = entry.value.slice(0, MAX_ARRAY_ITEMS);
  }
  return {
    status: "ok", asOfLap: packet.LapNumber, limitations,
    data: { values: shown, otherNames: ranked.slice(ENGINEER_DATA_MAX_VALUES).map(({ name }) => name) },
  };
}
