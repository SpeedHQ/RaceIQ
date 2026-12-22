import { type LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { LAP_TIME_LEAD_SEGMENT, type OpponentPaceRenderParametersV1, type OpponentPaceTextKeyV1, type LiveEngineerVoiceModeV1 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import damageCallouts from "@raceiq/live-engineer-core/contracts/damage-callouts.json";
import type { RaceEventV1 } from "./race-events/contracts";
import type { SpotterStateV1 } from "@raceiq/live-engineer-core/contracts/spotter-contracts";
import { CALLOUT_LOCALES } from "./callout-locales";
import { RISKY_DRIVER_REASONS } from "@raceiq/shared/telemetry/live/gap-trend";
import { EN_ONES, EN_TENS } from "./callout-locales/en";
import { FIXED_EVENT_KEYS, GAP_EVENT_KEYS, PLAN_EVENT_KEYS, type BodyworkComponent, type CalloutLocale, type CalloutScope, type DamageLineComponent, type DamagePart, type FixedEventKey, type FlagKey, type GapEventKey, type PlanEventKey, type PreviewLineId, type TrackSide, type Variants } from "./callout-locales/types";

export type LiveEngineerTextKey = `live_engineer_${string}` | "";

type Ahead = "ahead" | "not-ahead";
type IncidentPlace = "at-corner" | "after-corner" | "unlocated";
type IncidentTrackSuffix = "" | ".track-blocked" | ".track-gap" | ".off-track";
type WithOrGeneric<Detail extends string> = Detail | "generic";
type RaceTimePhraseId = "race-time-1-minute" | `race-time-${2 | 5 | 10 | 15}-minutes`;
export type LiveEngineerEventPhraseId =
  | FixedEventKey
  | `${PlanEventKey}.${WithOrGeneric<"with-summary">}`
  | `${GapEventKey}.${WithOrGeneric<"with-gap">}${"" | ".risky-medium" | ".risky-high"}`
  | `position-changed.${"unknown" | "current" | "gained-one" | "gained-many" | "lost"}`
  | `final-lap.${WithOrGeneric<"counted">}`
  | `fuel-${"low" | "critical"}.${WithOrGeneric<"with-laps">}`
  | `fuel-save-required.${WithOrGeneric<"shortfall">}`
  | `fuel-to-finish.${WithOrGeneric<"spare">}`
  | `race-finished.${WithOrGeneric<"with-position">}`
  | RaceTimePhraseId
  | `battle-ahead.${"two-cars" | "three-cars"}.${"with-gap" | "no-gap"}`
  | `lap-pace-neighbour.${"ahead" | "behind"}.${"faster" | "slower"}.${"timed" | "estimated"}`
  | `pace-update.${"faster" | "slower"}`
  | `hazard-stopped-ahead.${"many" | "with-distance" | "no-distance"}`
  | `hazard-stopped-ahead.located.${"many-blocked" | "many-gap" | "many-side" | "blocked" | "across" | `${"centre" | "left" | "right"}.${"blocking" | "off-track"}`}.${"with-distance" | "no-distance"}`
  | `hazard-slow-ahead.${"with-distance" | "no-distance"}`
  | `incident-crash.${Ahead}.${IncidentPlace}${IncidentTrackSuffix}`
  | `incident-pileup.${Ahead}.${IncidentPlace}.${"involved" | "unspecified"}${IncidentTrackSuffix}`
  | `risky-driver-${"ahead" | "behind"}.${"named" | "numbered"}.${"medium" | "high"}`
  | `flag-change.${FlagKey}`
  | `damage.${string}.${1 | 2 | 3}`
  | `damage-group.${1 | 2 | 3}`
  | `lap-completed.${"personal-best" | "faster-prefix" | "faster-suffix" | "faster-unmarked"}`;
export type LiveEngineerPhraseId =
  | LiveEngineerEventPhraseId
  | "lap-time"
  | `pace.${OpponentPaceRenderParametersV1["relation"]}.${CalloutScope}`
  | `opponent-lap.${"same" | "opponent-faster" | "you-faster"}`
  | `spotter.${SpotterStateV1}`
  | "compose.empty";

export interface LiveEngineerRenderedSpeech {
  textKey: LiveEngineerTextKey;
  phraseId: LiveEngineerPhraseId;
  text: string;
  segmentIds: readonly string[];
  voiceMode: LiveEngineerVoiceModeV1;
}

export interface LiveEngineerRenderLanguageOptions { language?: LiveEngineerCalloutLanguage }

const localeFor = (language: LiveEngineerCalloutLanguage | undefined): CalloutLocale => CALLOUT_LOCALES[language ?? "en"];

const textKeyFor = (relation: OpponentPaceRenderParametersV1["relation"]): OpponentPaceTextKeyV1 => ({
  "fastest-in-class": "live_engineer_opponent_fastest",
  "setting-race-pace": "live_engineer_opponent_setting_race_pace",
  "within-class-pace": "live_engineer_opponent_within_pace",
  "off-class-pace": "live_engineer_opponent_off_pace",
  "outlier-lap": "live_engineer_opponent_outlier",
}[relation] as OpponentPaceTextKeyV1);
const scopeWord = (scope: OpponentPaceRenderParametersV1["scope"]): "class" | "overall" => scope === "class" ? "class" : "overall";
const scopeTitle = (scope: OpponentPaceRenderParametersV1["scope"], language?: LiveEngineerCalloutLanguage): string => localeFor(language).scopeTitle[scopeWord(scope)];

function atomIntegerSegmentIds(value: number): string[] {
  if (value < 20) return [`number.atom.${EN_ONES[value]}`];
  return [`number.atom.${EN_TENS[Math.floor(value / 10)]}`, ...(value % 10 ? [`number.atom.${EN_ONES[value % 10]}`] : [])];
}
function integerSegmentIds(value: number): string[] {
  if (!Number.isInteger(value) || value < 0 || value > 999) return [];
  if (value < 100) return [`number.integer.${value}`];
  const remainder = value % 100;
  return [`number.atom.${EN_ONES[Math.floor(value / 100)]}`, "number.atom.hundred", ...(remainder ? atomIntegerSegmentIds(remainder) : [])];
}
function paceNumber(deltaMs: number): { segmentIds: string[]; singular: boolean } | null {
  if (!Number.isFinite(deltaMs) || deltaMs < 0 || deltaMs > 999_000) return null;
  const tenths = Math.floor((deltaMs + 50) / 100);
  const integer = Math.floor(tenths / 10);
  const fraction = tenths % 10;
  const segmentIds = integer ? integerSegmentIds(integer) : [];
  if (fraction) segmentIds.push(`number.tenth.${fraction}`);
  return { segmentIds, singular: tenths === 10 };
}
function paceTail(scope: "class" | "overall", relation: "within-class-pace" | "off-class-pace" | "outlier-lap", singular: boolean): string {
  const relationWord = relation === "within-class-pace" ? "from" : "off";
  return `pace.tail.${singular ? "second" : "seconds"}-${relationWord}-${scope}`;
}

type SeedOption = string | { seed?: string } | undefined;
const seedOf = (option: SeedOption): string | undefined => typeof option === "string" ? option : option?.seed;

function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}
function pickVariant<T>(variants: readonly T[], seed: string | undefined, salt: string): T {
  if (seed === undefined || variants.length < 2) return variants[0]!;
  return variants[fnv1a(`${seed}|${salt}`) % variants.length]!;
}

function deltaSpeech(deltaMs: number, locale: CalloutLocale): string | null {
  if (!Number.isFinite(deltaMs) || deltaMs < 0 || deltaMs > 999_000) return null;
  const tenths = Math.floor((deltaMs + 50) / 100);
  if (tenths >= 600) {
    const minutes = Math.floor(tenths / 600);
    const remainder = tenths % 600;
    return locale.lapTime.spoken(minutes, Math.floor(remainder / 10), remainder % 10);
  }
  if (tenths === 0) return locale.delta.underTenth;
  if (tenths === 1) return locale.delta.oneTenth;
  if (tenths === 5) return locale.delta.half;
  if (tenths < 10) return locale.delta.tenths(tenths);
  if (tenths === 10) return locale.delta.oneSecond;
  return locale.delta.seconds(Math.floor(tenths / 10), tenths % 10);
}
const deltaFallback = (deltaMs: number, locale: CalloutLocale): string => locale.delta.fallback((Math.abs(deltaMs) / 1000).toFixed(1));

function lapsPhrase(laps: number, locale: CalloutLocale, round: (value: number) => number = Math.floor): string | null {
  if (!Number.isFinite(laps) || laps < 0 || laps >= 1000) return null;
  if (laps < 1) return locale.laps.lessThanOne;
  return locale.laps.about(round(laps));
}

export function renderOpponentPaceText(parameters: OpponentPaceRenderParametersV1, voiceMode: LiveEngineerVoiceModeV1 = "automatic", seed?: string, language?: LiveEngineerCalloutLanguage): string {
  void voiceMode;
  const locale = localeFor(language);
  const scope = scopeWord(parameters.scope);
  const delta = deltaSpeech(Math.abs(parameters.deltaMs), locale) ?? deltaFallback(parameters.deltaMs, locale);
  const choose = (variants: Variants) => pickVariant(variants, seed, `pace/${parameters.relation}/${parameters.scope}`);
  switch (parameters.relation) {
    case "fastest-in-class": return choose(locale.pace.fastest[scope]);
    case "setting-race-pace": return choose(locale.pace.setting);
    case "within-class-pace": return choose(locale.pace.within(delta, scope));
    case "off-class-pace": return choose(locale.pace.off(delta, scope));
    case "outlier-lap": return choose(locale.pace.outlier(delta, scope));
  }
}

export function renderLapTime(ms: number, seedOption?: SeedOption, options: LiveEngineerRenderLanguageOptions = {}): LiveEngineerRenderedSpeech {
  const voiceMode = "automatic" as const;
  if (!Number.isInteger(ms) || ms < 1 || ms > 59_999_999) return { textKey: "live_engineer_exact_lap_time", phraseId: "lap-time", text: "", segmentIds: [], voiceMode };
  const locale = localeFor(options.language);
  const spokenMs = Math.max(100, Math.floor((ms + 50) / 100) * 100);
  const totalMinutes = Math.floor(spokenMs / 60_000);
  const remainder = spokenMs % 60_000;
  const seconds = Math.floor(remainder / 1000);
  const tenth = Math.floor((remainder % 1000) / 100);
  const spoken = locale.lapTime.spoken(totalMinutes, seconds, tenth);
  const segmentIds: string[] = [LAP_TIME_LEAD_SEGMENT];
  if (totalMinutes <= 9) segmentIds.push(`lap.body.${totalMinutes}-${String(seconds).padStart(2, "0")}`);
  else {
    if (totalMinutes < 100) segmentIds.push(`lap.minutes.${totalMinutes}`);
    else segmentIds.push(...integerSegmentIds(totalMinutes).map((id) => id.replace("number.integer.", "number.atom.")), "number.atom.minutes");
    if (seconds) segmentIds.push(`lap.seconds.${String(seconds).padStart(2, "0")}`);
  }
  if (tenth) segmentIds.push(`lap.tenth.${tenth}`);
  else segmentIds.push("lap.tail.flat");
  const text = pickVariant(locale.lapTime.variants(spoken), seedOf(seedOption), "lap-time");
  return { textKey: "live_engineer_exact_lap_time", phraseId: "lap-time", text, segmentIds, voiceMode };
}

export function renderOpponentPace(parameters: OpponentPaceRenderParametersV1, options: { voiceMode?: LiveEngineerVoiceModeV1; continuation?: boolean; seed?: string; language?: LiveEngineerCalloutLanguage } = {}): LiveEngineerRenderedSpeech {
  const voiceMode = options.voiceMode ?? "automatic";
  const text = renderOpponentPaceText(parameters, voiceMode, options.seed, options.language);
  const phraseId = `pace.${parameters.relation}.${scopeWord(parameters.scope)}` as const;
  if (parameters.relation === "fastest-in-class" || parameters.relation === "setting-race-pace") {
    const segmentIds = parameters.relation === "fastest-in-class" ? [`phrase.fastest.${parameters.scope}`] : ["phrase.setting-race-pace"];
    return { textKey: textKeyFor(parameters.relation), phraseId, text, segmentIds, voiceMode };
  }
  const number = paceNumber(Math.abs(parameters.deltaMs));
  if (!number) return { textKey: textKeyFor(parameters.relation), phraseId, text, segmentIds: [], voiceMode };
  const scope = scopeWord(parameters.scope);
  const lead = parameters.relation === "within-class-pace" ? "pace.lead.you-are" : "lap.lead.your-lap-was";
  const segmentIds = options.continuation ? [...number.segmentIds, paceTail(scope, parameters.relation, number.singular)] : [lead, ...number.segmentIds, paceTail(scope, parameters.relation, number.singular)];
  return { textKey: textKeyFor(parameters.relation), phraseId, text, segmentIds, voiceMode };
}

export function renderOpponentLapPace(parameters: OpponentPaceRenderParametersV1, options: { voiceMode?: LiveEngineerVoiceModeV1; seed?: string; language?: LiveEngineerCalloutLanguage } = {}): LiveEngineerRenderedSpeech {
  const voiceMode = options.voiceMode ?? "automatic";
  const locale = localeFor(options.language);
  const deltaMs = Math.abs(parameters.deltaMs);
  if (!deltaMs) return { textKey: "live_engineer_opponent_lap_pace", phraseId: "opponent-lap.same", text: pickVariant(locale.opponentLap.same, options.seed, "opponent-lap/same"), segmentIds: ["opponent-lap.same-pace"], voiceMode };
  const number = paceNumber(deltaMs);
  const spoken = deltaSpeech(deltaMs, locale) ?? deltaFallback(deltaMs, locale);
  const opponentFaster = parameters.deltaMs > 0;
  const text = opponentFaster
    ? pickVariant(locale.opponentLap.opponentFaster(spoken), options.seed, "opponent-lap/opponent")
    : pickVariant(locale.opponentLap.youFaster(spoken), options.seed, "opponent-lap/you");
  return { textKey: "live_engineer_opponent_lap_pace", phraseId: opponentFaster ? "opponent-lap.opponent-faster" : "opponent-lap.you-faster", text, segmentIds: number ? [`opponent-lap.lead.${opponentFaster ? "opponent-was" : "you-were"}`, ...number.segmentIds, `opponent-lap.tail.${number.singular ? "second" : "seconds"}-faster-last-lap`] : [], voiceMode };
}

export type LiveEngineerPreviewLine = PreviewLineId;
export function renderRadioCheck(options: LiveEngineerRenderLanguageOptions = {}): string { return localeFor(options.language).radioCheck; }
export function renderGreeting(options: LiveEngineerRenderLanguageOptions & { seed?: string } = {}): string { return pickVariant(localeFor(options.language).greeting, options.seed, "greeting"); }
export function renderPreviewLine(lineId: LiveEngineerPreviewLine, options: LiveEngineerRenderLanguageOptions = {}): { lineId: LiveEngineerPreviewLine; text: string } { return { lineId, text: localeFor(options.language).previewLines[lineId] }; }

export function renderSpotter(state: SpotterStateV1, options: LiveEngineerRenderLanguageOptions = {}): LiveEngineerRenderedSpeech {
  return { textKey: `live_engineer_spotter_${state.replaceAll("-", "_")}`, phraseId: `spotter.${state}`, text: localeFor(options.language).spotter[state], segmentIds: state === "clear" ? [] : [`spotter.${state}`], voiceMode: "automatic" };
}
export function spotterPhrases(language?: LiveEngineerCalloutLanguage): readonly string[] {
  const spotter = localeFor(language).spotter;
  return [...Object.values(spotter), `${spotter["car-left"]} ${spotter["car-right"]}`];
}
export const SPOTTER_PHRASES: readonly string[] = spotterPhrases("en");

export function composeRadioMessage(parts: readonly LiveEngineerRenderedSpeech[], seed?: string, joining: "spoken" | "plain" = "spoken", options: LiveEngineerRenderLanguageOptions = {}): LiveEngineerRenderedSpeech {
  if (parts.length === 0) return { textKey: "", phraseId: "compose.empty", text: "", segmentIds: [], voiceMode: "automatic" };
  if (parts.length === 1) return parts[0]!;
  const { joiners, lowercaseStart } = localeFor(options.language).compose;
  const segmentIds = parts.flatMap((part) => part.segmentIds);
  const spoken = parts.map((part) => part.text.trim()).filter(Boolean);
  let text = spoken[0] ?? "";
  for (let index = 1; index < spoken.length; index += 1) {
    const next = spoken[index]!;
    const joiner = joining === "spoken" && lowercaseStart?.test(next) ? pickVariant(joiners, seed, `compose/${index}`) : " ";
    if (joiner === " ") text = `${text} ${next}`;
    else text = `${text.replace(/[.!?]+$/, "")}${joiner}${next.charAt(0).toLowerCase()}${next.slice(1)}`;
  }
  return { textKey: parts[0]!.textKey, phraseId: parts[0]!.phraseId, text, segmentIds, voiceMode: parts[0]!.voiceMode };
}

export function formatLapTime(ms: number): string { return `${(ms / 1000).toFixed(3)}`; }

type EventPayload = Readonly<Record<string, unknown>>;
interface EventSpeech { phraseId: LiveEngineerEventPhraseId; variants: Variants }
type EventVariants = (payload: EventPayload, locale: CalloutLocale) => EventSpeech | undefined;
const speech = (phraseId: LiveEngineerEventPhraseId, variants: Variants): EventSpeech => ({ phraseId, variants });
const finiteNumber = (value: unknown): number | undefined => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const positionWords = (value: unknown, locale: CalloutLocale): string | undefined => {
  const position = finiteNumber(value);
  return position !== undefined && Number.isInteger(position) && position >= 1 && position <= 999 ? locale.position(position) : undefined;
};
const gapDurationSpeech = (seconds: number, locale: CalloutLocale): string | undefined => {
  if (seconds >= 60) {
    const whole = Math.round(seconds);
    return locale.gapTime(Math.floor(whole / 60), whole % 60);
  }
  return deltaSpeech(seconds * 1000, locale) ?? undefined;
};
const gapSpeech = (payload: EventPayload, locale: CalloutLocale): string | undefined => {
  const gap = finiteNumber(payload.gapSeconds);
  return gap !== undefined && gap > 0 ? gapDurationSpeech(gap, locale) : undefined;
};

function positionVariants(payload: EventPayload, locale: CalloutLocale): EventSpeech {
  const current = positionWords(payload.position, locale);
  if (!current) return speech("position-changed.unknown", locale.positionChange.unknown);
  const now = finiteNumber(payload.position)!;
  const before = finiteNumber(payload.previous) ?? finiteNumber(payload.previousPosition);
  const places = before !== undefined && Number.isInteger(before) && before >= 1 && before !== now ? Math.abs(before - now) : undefined;
  if (places === undefined || before === undefined) return speech("position-changed.current", locale.positionChange.current(current));
  const count = locale.integerWords(places);
  if (before > now) return places === 1 ? speech("position-changed.gained-one", locale.positionChange.gainedOne(current)) : speech("position-changed.gained-many", locale.positionChange.gainedMany(current, count));
  return speech("position-changed.lost", locale.positionChange.lost(current, places, count));
}
function finalLapVariants(payload: EventPayload, locale: CalloutLocale): EventSpeech {
  const lap = finiteNumber(payload.lap);
  const total = finiteNumber(payload.totalLaps);
  const counted = lap !== undefined && total !== undefined && Number.isInteger(lap) && Number.isInteger(total) && lap >= 1 && lap === total && total <= 999 ? { lap: locale.integerWords(lap), total: locale.integerWords(total) } : undefined;
  return speech(counted ? "final-lap.counted" : "final-lap.generic", locale.finalLap(counted));
}
const fuelVariants = (level: "low" | "critical"): EventVariants => (payload, locale) => {
  const lines = locale.fuel[level];
  const remaining = finiteNumber(payload.remainingLaps);
  const phrase = remaining === undefined ? null : lapsPhrase(remaining, locale);
  return phrase ? speech(`fuel-${level}.with-laps`, [...lines.withLaps(phrase), lines.generic[0]]) : speech(`fuel-${level}.generic`, lines.generic);
};
const RACE_TIME_PHRASES: Readonly<Record<number, RaceTimePhraseId>> = {
  15: "race-time-15-minutes", 10: "race-time-10-minutes", 5: "race-time-5-minutes", 2: "race-time-2-minutes", 1: "race-time-1-minute",
};
function raceTimeSpeech(phraseId: RaceTimePhraseId, payload: EventPayload, locale: CalloutLocale): EventSpeech {
  const minutes = finiteNumber(payload.minutesRemaining);
  if (minutes === undefined || !Number.isInteger(minutes) || minutes < 1 || minutes > 999) return speech(phraseId, []);
  return speech(phraseId, locale.raceTime(minutes));
}
const CONTINUATION_GAP_KEY = /^gap-(ahead|behind)-(still|reversed)-(closing|growing)(?:-explicit)?$/;
const REPEAT_GAP_KEY = /^gap-(ahead|behind)-still-(closing|growing)$/;
const gapRateSpeech = (key: GapEventKey, payload: EventPayload, gapWords: string | undefined, locale: CalloutLocale): string | undefined => {
  if (key.startsWith("gap-behind-")) return undefined;
  const perLap = finiteNumber(payload.closingSPerLap);
  const gap = finiteNumber(payload.gapSeconds);
  const rate = perLap !== undefined && perLap !== 0 && (gap === undefined || Math.abs(perLap) < gap)
    ? gapDurationSpeech(Math.abs(perLap), locale)
    : null;
  if (!rate) return undefined;
  const driverGaining = key.startsWith("gap-ahead-") === /-closing(?:-explicit)?$/.test(key);
  return driverGaining ? locale.gapRate.gaining(rate, gapWords) : locale.gapRate.losing(rate, gapWords);
};
const gapVariants = (key: GapEventKey): EventVariants => (payload, locale) => {
  const line = locale.gaps[key];
  const gap = gapSpeech(payload, locale);
  const detail = gap ? "with-gap" : "generic";
  if (gap && REPEAT_GAP_KEY.test(key)) return speech(`${key}.${detail}`, [locale.gapRepeat(gap)]);
  const rate = gapRateSpeech(key, payload, gap ?? undefined, locale);
  const variants = rate ? [rate] : gap ? (CONTINUATION_GAP_KEY.test(key) ? [line.withGap(gap)] : [line.withGap(gap), ...line.generic]) : line.generic;
  if (!RISKY_DRIVER_REASONS.some((value) => value === payload.riskReason)) return speech(`${key}.${detail}`, variants);
  const level = payload.riskLevel === "high" ? "high" : "medium";
  return speech(`${key}.${detail}.risky-${level}`, variants.map((variant) => `${variant} ${locale.gapRisk[level]}`));
};
function battleAheadVariants(payload: EventPayload, locale: CalloutLocale): EventSpeech {
  const three = finiteNumber(payload.carCount) === 3;
  const gap = gapSpeech(payload, locale);
  return speech(`battle-ahead.${three ? "three-cars" : "two-cars"}.${gap ? "with-gap" : "no-gap"}`, locale.battleAhead(three, gap));
}
function paceUpdateVariants(payload: EventPayload, locale: CalloutLocale): EventSpeech | undefined {
  const deltaMs = finiteNumber(payload.deltaMs);
  if (deltaMs === undefined || deltaMs === 0) return undefined;
  const delta = deltaSpeech(Math.abs(deltaMs), locale) ?? deltaFallback(deltaMs, locale);
  const faster = deltaMs < 0;
  return speech(`pace-update.${faster ? "faster" : "slower"}`, locale.paceUpdate(faster, delta));
}
function lapPaceNeighbourVariants(payload: EventPayload, locale: CalloutLocale): EventSpeech | undefined {
  const side = payload.side === "ahead" || payload.side === "behind" ? payload.side : undefined;
  const deltaS = finiteNumber(payload.deltaS);
  if (!side || deltaS === undefined || deltaS === 0) return undefined;
  const delta = deltaSpeech(Math.abs(deltaS) * 1000, locale) ?? deltaFallback(deltaS * 1000, locale);
  const faster = deltaS < 0;
  const estimated = payload.source === "derived";
  return speech(`lap-pace-neighbour.${side}.${faster ? "faster" : "slower"}.${estimated ? "estimated" : "timed"}`, locale.lapPaceNeighbour(side, faster, delta, estimated));
}
const hazardDistance = (payload: EventPayload, locale: CalloutLocale): string | undefined => {
  const metres = finiteNumber(payload.distanceM);
  if (metres === undefined || metres <= 0) return undefined;
  const words = locale.integerWords(Math.max(50, Math.round(metres / 50) * 50));
  return words || undefined;
};
const incidentCorner = (payload: EventPayload): string | undefined =>
  typeof payload.corner === "string" && payload.corner.trim() ? payload.corner.trim() : undefined;
const TRACK_SIDES: readonly TrackSide[] = ["left", "centre", "right"];
const trackSide = (value: unknown): TrackSide | undefined => TRACK_SIDES.find((side) => side === value);
function incidentCrashVariants(payload: EventPayload, locale: CalloutLocale): EventSpeech | undefined {
  const ahead = payload.ahead === true;
  const corner = incidentCorner(payload);
  const after = payload.afterCorner === true;
  const note = incidentTrackNote(payload, locale);
  const track = !corner && note?.id === ".off-track" ? undefined : note;
  const suffix = (variants: readonly string[]): readonly string[] => (track ? variants.map((variant) => `${variant} ${track.text}`) : variants);
  if (!corner) return speech(`incident-crash.not-ahead.unlocated${track?.id ?? ""}`, suffix(locale.incident.crashUnlocated()));
  return speech(`incident-crash.${ahead ? "ahead" : "not-ahead"}.${after ? "after-corner" : "at-corner"}${track?.id ?? ""}`, suffix(locale.incident.crash(ahead, corner, after)));
}
function incidentTrackNote(payload: EventPayload, locale: CalloutLocale): { id: ".track-blocked" | ".track-gap" | ".off-track"; text: string } | undefined {
  if (payload.onTrack === false) return { id: ".off-track", text: locale.incident.track.offTrack };
  if (payload.onTrack !== true) return undefined;
  if (payload.clearSide === "none") return { id: ".track-blocked", text: locale.incident.track.blocked };
  const clear = trackSide(payload.clearSide);
  return clear ? { id: ".track-gap", text: locale.incident.track.gap(clear) } : undefined;
}
function incidentPileupVariants(payload: EventPayload, locale: CalloutLocale): EventSpeech | undefined {
  const count = finiteNumber(payload.carCount);
  const involved = count !== undefined && Number.isInteger(count) && count >= 2 ? locale.integerWords(count) : "";
  const ahead = payload.ahead === true;
  const corner = incidentCorner(payload);
  const after = payload.afterCorner === true;
  const tail = involved ? "involved" : "unspecified";
  const note = incidentTrackNote(payload, locale);
  const track = !corner && note?.id === ".off-track" ? undefined : note;
  const suffix = (variants: readonly string[]): readonly string[] => (track ? variants.map((variant) => `${variant} ${track.text}`) : variants);
  const id = (place: string) => `incident-pileup.${place}.${tail}${track?.id ?? ""}` as LiveEngineerEventPhraseId;
  if (!corner) return speech(id("not-ahead.unlocated"), suffix(locale.incident.pileupUnlocated(involved)));
  return speech(id(`${ahead ? "ahead" : "not-ahead"}.${after ? "after-corner" : "at-corner"}`), suffix(locale.incident.pileup(ahead, corner, after, involved)));
}
const riskyDriverVariants = (ahead: boolean): EventVariants => (payload, locale) => {
  const side = ahead ? "ahead" : "behind";
  const name = typeof payload.driverName === "string" ? payload.driverName.trim() : "";
  const level = payload.level === "high" ? "high" : "medium";
  if (name) return speech(`risky-driver-${side}.named.${level}`, locale.riskyDriver.named(name, ahead, level));
  const number = typeof payload.carNumber === "string" || typeof payload.carNumber === "number" ? String(payload.carNumber).trim() : "";
  return speech(`risky-driver-${side}.numbered.${level}`, locale.riskyDriver.numbered(number || String(payload.carId), ahead, level));
};
const HAZARD_ACROSS_COVERAGE = 0.5;
function hazardStoppedLocated(payload: EventPayload, locale: CalloutLocale, side: TrackSide): EventSpeech {
  const { located } = locale.hazards;
  const many = (finiteNumber(payload.carCount) ?? 1) >= 2;
  const clear = trackSide(payload.clearSide);
  const blocked = payload.clearSide === "none";
  if (many) {
    if (blocked) return speech("hazard-stopped-ahead.located.many-blocked.no-distance", located.manyBlocked);
    return clear && (finiteNumber(payload.coverage) ?? 0) > 0
      ? speech("hazard-stopped-ahead.located.many-gap.no-distance", located.manyGap(clear))
      : speech("hazard-stopped-ahead.located.many-side.no-distance", located.manySide(side));
  }
  const distance = hazardDistance(payload, locale);
  const tail = distance ? "with-distance" : "no-distance";
  if (blocked) return speech(`hazard-stopped-ahead.located.blocked.${tail}`, located.stoppedBlocked(distance));
  if (clear && (finiteNumber(payload.coverage) ?? 0) >= HAZARD_ACROSS_COVERAGE) return speech(`hazard-stopped-ahead.located.across.${tail}`, located.stoppedAcross(clear, distance));
  const blocking = payload.blocking === true;
  return speech(`hazard-stopped-ahead.located.${side}.${blocking ? "blocking" : "off-track"}.${tail}`, located.stoppedSide(side, blocking, distance));
}
function hazardStoppedVariants(payload: EventPayload, locale: CalloutLocale): EventSpeech {
  const side = trackSide(payload.side);
  if (side) return hazardStoppedLocated(payload, locale, side);
  if ((finiteNumber(payload.carCount) ?? 1) >= 2) return speech("hazard-stopped-ahead.many", locale.hazards.stoppedMany);
  const distance = hazardDistance(payload, locale);
  return speech(distance ? "hazard-stopped-ahead.with-distance" : "hazard-stopped-ahead.no-distance", locale.hazards.stopped(distance));
}
function hazardSlowVariants(payload: EventPayload, locale: CalloutLocale): EventSpeech {
  const distance = hazardDistance(payload, locale);
  return speech(distance ? "hazard-slow-ahead.with-distance" : "hazard-slow-ahead.no-distance", locale.hazards.slow(distance));
}
function fuelSaveVariants(payload: EventPayload, locale: CalloutLocale): EventSpeech {
  const reserve = finiteNumber(payload.reserveLaps);
  const shortfall = reserve !== undefined && reserve < 0 ? lapsPhrase(-reserve, locale, Math.ceil) : null;
  return speech(shortfall ? "fuel-save-required.shortfall" : "fuel-save-required.generic", locale.fuel.save(shortfall ?? undefined));
}
function fuelToFinishVariants(payload: EventPayload, locale: CalloutLocale): EventSpeech {
  const reserve = finiteNumber(payload.reserveLaps);
  const spare = reserve !== undefined && reserve >= 1 ? lapsPhrase(reserve, locale) : null;
  return speech(spare ? "fuel-to-finish.spare" : "fuel-to-finish.generic", locale.fuel.toFinish(spare ?? undefined));
}

function planSummary(payload: EventPayload, locale: CalloutLocale): string | undefined {
  const stops = finiteNumber(payload.remainingStops);
  if (stops === undefined || !Number.isInteger(stops) || stops < 0 || stops > 99) return undefined;
  const lap = finiteNumber(payload.nextStopLap);
  return locale.plan.summary(stops, stops > 0 && lap !== undefined && Number.isInteger(lap) && lap >= 1 && lap <= 999 ? lap : undefined);
}
function raceFinishedVariants(payload: EventPayload, locale: CalloutLocale): EventSpeech {
  const position = positionWords(payload.position, locale);
  return position ? speech("race-finished.with-position", locale.raceFinished.withPosition(position)) : speech("race-finished.generic", locale.raceFinished.generic);
}
const planVariants = (key: PlanEventKey): EventVariants => (payload, locale) => {
  const leads = locale.plan.leads[key];
  const summary = planSummary(payload, locale);
  return summary ? speech(`${key}.with-summary`, leads.map((lead) => `${lead} ${summary}`)) : speech(`${key}.generic`, leads);
};

const RACE_ENGINEER_EVENT_VARIANTS: Readonly<Record<string, EventVariants>> = {
  ...Object.fromEntries(FIXED_EVENT_KEYS.map((key): [string, EventVariants] => [key, (_payload, locale) => speech(key, locale.fixed[key])])),
  ...Object.fromEntries(PLAN_EVENT_KEYS.map((key): [string, EventVariants] => [key, planVariants(key)])),
  ...Object.fromEntries(GAP_EVENT_KEYS.map((key): [string, EventVariants] => [key, gapVariants(key)])),
  "position-changed": positionVariants,
  "final-lap": finalLapVariants,
  "fuel-low": fuelVariants("low"),
  "fuel-critical": fuelVariants("critical"),
  "race-finished": raceFinishedVariants,
  "battle-ahead": battleAheadVariants,
  "pace-update": paceUpdateVariants,
  "lap-pace-neighbour": lapPaceNeighbourVariants,
  "hazard-stopped-ahead": hazardStoppedVariants,
  "hazard-slow-ahead": hazardSlowVariants,
  "incident-crash": incidentCrashVariants,
  "incident-pileup": incidentPileupVariants,
  "risky-driver-ahead": riskyDriverVariants(true),
  "risky-driver-behind": riskyDriverVariants(false),
  "fuel-save-required": fuelSaveVariants,
  "fuel-to-finish": fuelToFinishVariants,
};
const MECHANICAL_FLAG_CALLOUT = { flag: "mechanical", segment: "mechanical-flag" } as const;
const FLAG_CALLOUTS: Readonly<Record<string, { flag: FlagKey; segment: string }>> = {
  black: { flag: "black", segment: "black-flag" },
  blue: { flag: "blue", segment: "blue-flag" },
  green: { flag: "green", segment: "green-flag" },
  yellow: { flag: "yellow", segment: "yellow-flag" },
  red: { flag: "red", segment: "red-flag" },
  white: { flag: "white", segment: "white-flag" },
  checkered: { flag: "checkered", segment: "checkered-flag" },
  penalty: { flag: "penalty", segment: "penalty-flag" },
  black_white: { flag: "black_white", segment: "black-white-flag" },
  red_yellow_stripes: { flag: "red_yellow_stripes", segment: "red-yellow-stripes-flag" },
  orange: MECHANICAL_FLAG_CALLOUT, orange_circle: MECHANICAL_FLAG_CALLOUT, repair: MECHANICAL_FLAG_CALLOUT,
  none: { flag: "none", segment: "flags-cleared" },
};
const damageCalloutsByComponent = new Map(damageCallouts.map((signal) => [signal.component, signal]));
const DAMAGE_STAGE_SEGMENT = { 1: "", 2: "heavy-", 3: "severe-" } as const;
const FASTER_LAP_PLACEMENTS = ["prefix", "suffix", "none"] as const;
function encourageLap(lapText: string, improvement: unknown, seed: string | undefined, locale: CalloutLocale): { text: string; phraseId: LiveEngineerEventPhraseId } {
  const { personalBest, fasterPrefix, fasterSuffix } = locale.encouragement;
  if (improvement === "personal-best") return { text: `${pickVariant(personalBest, seed, "lap-improvement/personal-best")} ${lapText}`, phraseId: "lap-completed.personal-best" };
  if (improvement !== "faster") return { text: lapText, phraseId: "lap-completed" };
  switch (pickVariant(FASTER_LAP_PLACEMENTS, seed, "lap-improvement/faster/placement")) {
    case "prefix": return { text: `${pickVariant(fasterPrefix, seed, "lap-improvement/faster/prefix")} ${lapText}`, phraseId: "lap-completed.faster-prefix" };
    case "suffix": return { text: `${lapText} ${pickVariant(fasterSuffix, seed, "lap-improvement/faster/suffix")}`, phraseId: "lap-completed.faster-suffix" };
    case "none": return { text: lapText, phraseId: "lap-completed.faster-unmarked" };
  }
}
const MAX_LISTED_DAMAGE_PARTS = 3;
const damagePartName = (component: string, locale: CalloutLocale): string | undefined => {
  const signal = damageCalloutsByComponent.get(component);
  if (!signal) return undefined;
  return "part" in signal && signal.part ? locale.damage.parts[signal.part as DamagePart] : locale.damage.bodyworkParts[component as BodyworkComponent];
};
const groupedDamageText = (components: readonly string[], level: 1 | 2 | 3, locale: CalloutLocale): string => {
  if (components.length > MAX_LISTED_DAMAGE_PARTS) return locale.damage.allOver[level];
  return locale.damage.grouped[level](components.map((component) => damagePartName(component, locale)).filter((name) => name !== undefined));
};
const CLEAR_FLAG_TRANSITIONS: Readonly<Record<string, true>> = { "green>none": true, "none>green": true };
export function renderRaceEngineerEvent(event: RaceEventV1, options: { voiceMode?: LiveEngineerVoiceModeV1; seed?: string; contextFree?: boolean; language?: LiveEngineerCalloutLanguage; flagFollowUp?: boolean } = {}): LiveEngineerRenderedSpeech | null {
  // Pit lane entry and exit are things the driver just did; announcing them adds no actionable information.
  if (event.eventKey === "pit-entry" || event.eventKey === "pit-exit") return null;
  // Green and clear tell the driver the same thing; announcing one right after the other is noise.
  if (event.eventKey === "flag-change" && Object.hasOwn(CLEAR_FLAG_TRANSITIONS, `${String(event.payload.previous ?? "")}>${String(event.payload.current ?? "")}`.toLowerCase())) return null;
  const locale = localeFor(options.language);
  if (event.eventKey === "damage-reported") {
    const component = event.payload.component;
    const level = event.payload.level;
    const signal = typeof component === "string" ? damageCalloutsByComponent.get(component) : undefined;
    if (!signal || (level !== 1 && level !== 2 && level !== 3)) return null;
    const others = event.payload.others;
    if (Array.isArray(others) && others.length > 0) {
      return {
        textKey: "live_engineer_damage_group",
        phraseId: `damage-group.${level}`,
        text: groupedDamageText([component as string, ...others.map(String)], level, locale),
        segmentIds: [`race-engineer.damage-${DAMAGE_STAGE_SEGMENT[level]}${component}`],
        voiceMode: options.voiceMode ?? "automatic",
      };
    }
    const variants = "part" in signal && signal.part ? locale.damage.stage[level](locale.damage.parts[signal.part as DamagePart]) : level === 1 && "lines" in signal ? locale.damage.lines[signal.component as DamageLineComponent] : undefined;
    if (!variants?.length) return null;
    return {
      textKey: `live_engineer_damage_${component}`,
      phraseId: `damage.${component as string}.${level}`,
      text: pickVariant(variants, options.seed, `damage/${component}/${level}`),
      segmentIds: [`race-engineer.damage-${DAMAGE_STAGE_SEGMENT[level]}${component}`],
      voiceMode: options.voiceMode ?? "automatic",
    };
  }
  const minutes = event.payload.minutesRemaining;
  const isRaceTime = event.eventKey === "race-time-remaining";
  const raceTimePhrase = isRaceTime && typeof minutes === "number" ? RACE_TIME_PHRASES[minutes] : undefined;
  const speechKey = isRaceTime
    ? raceTimePhrase ?? ""
    // Adopting a recalculated plan activates a new plan, so it shares the plan-set line.
    : event.eventKey === "plan-adopted" ? "plan-switched"
      : event.eventKey === "race-finished" && [1, 2, 3].includes(event.payload.position as number) ? `race-finished-p${event.payload.position}` : options.contextFree && CONTINUATION_GAP_KEY.test(event.eventKey) ? `${event.eventKey}-explicit` : event.eventKey;
  const eventSpeech = isRaceTime
    ? (raceTimePhrase ? raceTimeSpeech(raceTimePhrase, event.payload, locale) : undefined)
    : (Object.hasOwn(RACE_ENGINEER_EVENT_VARIANTS, speechKey) ? RACE_ENGINEER_EVENT_VARIANTS[speechKey]!(event.payload, locale) : undefined);
  if (!eventSpeech?.variants.length) return null;
  const flagCallout = event.eventKey === "flag-change" ? FLAG_CALLOUTS[String(event.payload.current ?? "").toLowerCase()] : undefined;
  const picked = pickVariant(flagCallout ? locale.flags[flagCallout.flag] : eventSpeech.variants, options.seed, speechKey);
  const rawSectors = Array.isArray(event.payload.sectors) ? event.payload.sectors : [event.payload.sector];
  const sectors = [...new Set(rawSectors.filter((value): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 999))];
  const rawClearedSectors = Array.isArray(event.payload.clearedSectors) ? event.payload.clearedSectors : [event.payload.clearedSector];
  const clearedSectors = [...new Set(rawClearedSectors.filter((value): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 999))];
  const isSectorClear = flagCallout?.flag === "yellow" && clearedSectors.length > 0 && sectors.length > 0;
  const flagText = isSectorClear
    ? locale.flagSectorClearLine(clearedSectors.map((sector) => locale.integerWords(sector)), sectors.map((sector) => locale.integerWords(sector)))
    : flagCallout && flagCallout.flag !== "none" && sectors.length > 0
      ? locale.flagSectorLine(picked.replace(/[.!?]+$/, ""), sectors.map((sector) => locale.integerWords(sector)))
      : picked;
  const text = flagCallout && flagCallout.flag !== "none" && options.flagFollowUp && event.payload.reminder !== true && !isSectorClear ? locale.flagFollowUp(flagText) : flagText;
  const phraseId: LiveEngineerEventPhraseId = flagCallout ? `flag-change.${flagCallout.flag}` : eventSpeech.phraseId;
  const voiceMode = options.voiceMode ?? "automatic";
  if (speechKey === "pit-this-lap" || speechKey === "pit-pit-pit") return { textKey: `live_engineer_${speechKey}`, phraseId, text, segmentIds: [], voiceMode };
  const segmentId = flagCallout ? `race-engineer.${flagCallout.segment}` : `race-engineer.${speechKey}`;
  const lapTimeMs = event.eventKey === "lap-completed" ? finiteNumber(event.payload.lapTimeMs) ?? (finiteNumber(event.payload.time) !== undefined ? Math.round(finiteNumber(event.payload.time)! * 1000) : undefined) : undefined;
  if (lapTimeMs !== undefined) {
    const lap = renderLapTime(lapTimeMs, options.seed, { language: options.language });
    if (lap.segmentIds.length) {
      const encouraged = encourageLap(lap.text, event.payload.improvement, options.seed, locale);
      return { textKey: `live_engineer_${event.eventKey}`, phraseId: encouraged.phraseId, text: encouraged.text, segmentIds: lap.segmentIds, voiceMode };
    }
  }
  return { textKey: `live_engineer_${event.eventKey}`, phraseId, text, segmentIds: [segmentId], voiceMode };
}
export { scopeTitle };
