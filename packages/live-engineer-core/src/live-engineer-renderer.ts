import { type LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import type { OpponentPaceRenderParametersV1, OpponentPaceTextKeyV1, LiveEngineerVoiceModeV1 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import damageCallouts from "@raceiq/live-engineer-core/contracts/damage-callouts.json";
import type { RaceEngineerTriggerEventV1 } from "./race-engineer-triggers/contracts";
import type { SpotterStateV1 } from "@raceiq/live-engineer-core/contracts/spotter-contracts";
import { CALLOUT_LOCALES } from "./callout-locales";
import { EN_ONES, EN_TENS } from "./callout-locales/en";
import { FIXED_EVENT_KEYS, GAP_EVENT_KEYS, PLAN_EVENT_KEYS, type CalloutLocale, type DamageLineComponent, type DamagePart, type FlagKey, type PreviewLineId, type Variants } from "./callout-locales/types";

export interface LiveEngineerRenderedSpeech {
  textKey: string;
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
  if (!Number.isInteger(ms) || ms < 1 || ms > 59_999_999) return { textKey: "live_engineer_exact_lap_time", text: "", segmentIds: [], voiceMode };
  const locale = localeFor(options.language);
  const spokenMs = Math.max(100, Math.floor((ms + 50) / 100) * 100);
  const totalMinutes = Math.floor(spokenMs / 60_000);
  const remainder = spokenMs % 60_000;
  const seconds = Math.floor(remainder / 1000);
  const tenth = Math.floor((remainder % 1000) / 100);
  const spoken = locale.lapTime.spoken(totalMinutes, seconds, tenth);
  const segmentIds: string[] = ["lap.lead.your-lap-was"];
  if (totalMinutes <= 9) segmentIds.push(`lap.body.${totalMinutes}-${String(seconds).padStart(2, "0")}`);
  else {
    if (totalMinutes < 100) segmentIds.push(`lap.minutes.${totalMinutes}`);
    else segmentIds.push(...integerSegmentIds(totalMinutes).map((id) => id.replace("number.integer.", "number.atom.")), "number.atom.minutes");
    if (seconds) segmentIds.push(`lap.seconds.${String(seconds).padStart(2, "0")}`);
  }
  if (tenth) segmentIds.push(`lap.tenth.${tenth}`);
  else segmentIds.push("lap.tail.flat");
  const text = pickVariant(locale.lapTime.variants(spoken), seedOf(seedOption), "lap-time");
  return { textKey: "live_engineer_exact_lap_time", text, segmentIds, voiceMode };
}

export function renderOpponentPace(parameters: OpponentPaceRenderParametersV1, options: { voiceMode?: LiveEngineerVoiceModeV1; continuation?: boolean; seed?: string; language?: LiveEngineerCalloutLanguage } = {}): LiveEngineerRenderedSpeech {
  const voiceMode = options.voiceMode ?? "automatic";
  const text = renderOpponentPaceText(parameters, voiceMode, options.seed, options.language);
  if (parameters.relation === "fastest-in-class" || parameters.relation === "setting-race-pace") {
    const segmentIds = parameters.relation === "fastest-in-class" ? [`phrase.fastest.${parameters.scope}`] : ["phrase.setting-race-pace"];
    return { textKey: textKeyFor(parameters.relation), text, segmentIds, voiceMode };
  }
  const number = paceNumber(Math.abs(parameters.deltaMs));
  if (!number) return { textKey: textKeyFor(parameters.relation), text, segmentIds: [], voiceMode };
  const scope = scopeWord(parameters.scope);
  const lead = parameters.relation === "within-class-pace" ? "pace.lead.you-are" : "lap.lead.your-lap-was";
  const segmentIds = options.continuation ? [...number.segmentIds, paceTail(scope, parameters.relation, number.singular)] : [lead, ...number.segmentIds, paceTail(scope, parameters.relation, number.singular)];
  return { textKey: textKeyFor(parameters.relation), text, segmentIds, voiceMode };
}

export function renderOpponentLapPace(parameters: OpponentPaceRenderParametersV1, options: { voiceMode?: LiveEngineerVoiceModeV1; seed?: string; language?: LiveEngineerCalloutLanguage } = {}): LiveEngineerRenderedSpeech {
  const voiceMode = options.voiceMode ?? "automatic";
  const locale = localeFor(options.language);
  const deltaMs = Math.abs(parameters.deltaMs);
  if (!deltaMs) return { textKey: "live_engineer_opponent_lap_pace", text: pickVariant(locale.opponentLap.same, options.seed, "opponent-lap/same"), segmentIds: ["opponent-lap.same-pace"], voiceMode };
  const number = paceNumber(deltaMs);
  const spoken = deltaSpeech(deltaMs, locale) ?? deltaFallback(deltaMs, locale);
  const opponentFaster = parameters.deltaMs > 0;
  const text = opponentFaster
    ? pickVariant(locale.opponentLap.opponentFaster(spoken), options.seed, "opponent-lap/opponent")
    : pickVariant(locale.opponentLap.youFaster(spoken), options.seed, "opponent-lap/you");
  return { textKey: "live_engineer_opponent_lap_pace", text, segmentIds: number ? [`opponent-lap.lead.${opponentFaster ? "opponent-was" : "you-were"}`, ...number.segmentIds, `opponent-lap.tail.${number.singular ? "second" : "seconds"}-faster-last-lap`] : [], voiceMode };
}

export type LiveEngineerPreviewLine = PreviewLineId;
export function renderRadioCheck(options: LiveEngineerRenderLanguageOptions = {}): string { return localeFor(options.language).radioCheck; }
export function renderGreeting(options: LiveEngineerRenderLanguageOptions & { seed?: string } = {}): string { return pickVariant(localeFor(options.language).greeting, options.seed, "greeting"); }
export function renderPreviewLine(lineId: LiveEngineerPreviewLine, options: LiveEngineerRenderLanguageOptions = {}): { lineId: LiveEngineerPreviewLine; text: string } { return { lineId, text: localeFor(options.language).previewLines[lineId] }; }

export function renderSpotter(state: SpotterStateV1, options: LiveEngineerRenderLanguageOptions = {}): LiveEngineerRenderedSpeech {
  return { textKey: `live_engineer_spotter_${state.replaceAll("-", "_")}`, text: localeFor(options.language).spotter[state], segmentIds: state === "clear" ? [] : [`spotter.${state}`], voiceMode: "automatic" };
}
export function spotterPhrases(language?: LiveEngineerCalloutLanguage): readonly string[] {
  const spotter = localeFor(language).spotter;
  return [...Object.values(spotter), `${spotter["car-left"]} ${spotter["car-right"]}`];
}
export const SPOTTER_PHRASES: readonly string[] = spotterPhrases("en");

export function composeRadioMessage(parts: readonly LiveEngineerRenderedSpeech[], seed?: string, joining: "spoken" | "plain" = "spoken", options: LiveEngineerRenderLanguageOptions = {}): LiveEngineerRenderedSpeech {
  if (parts.length === 0) return { textKey: "", text: "", segmentIds: [], voiceMode: "automatic" };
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
  return { textKey: parts[0]!.textKey, text, segmentIds, voiceMode: parts[0]!.voiceMode };
}

export function formatLapTime(ms: number): string { return `${(ms / 1000).toFixed(3)}`; }

type EventPayload = Readonly<Record<string, unknown>>;
type EventVariants = (payload: EventPayload, locale: CalloutLocale) => Variants;
const finiteNumber = (value: unknown): number | undefined => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const positionWords = (value: unknown, locale: CalloutLocale): string | undefined => {
  const position = finiteNumber(value);
  return position !== undefined && Number.isInteger(position) && position >= 1 && position <= 999 ? locale.position(position) : undefined;
};
const gapSpeech = (payload: EventPayload, locale: CalloutLocale): string | undefined => {
  const gap = finiteNumber(payload.gapSeconds);
  return gap !== undefined && gap > 0 ? deltaSpeech(gap * 1000, locale) ?? undefined : undefined;
};

function positionVariants(payload: EventPayload, locale: CalloutLocale): Variants {
  const current = positionWords(payload.position, locale);
  if (!current) return locale.positionChange.unknown;
  const now = finiteNumber(payload.position)!;
  const before = finiteNumber(payload.previous) ?? finiteNumber(payload.previousPosition);
  const places = before !== undefined && Number.isInteger(before) && before >= 1 && before !== now ? Math.abs(before - now) : undefined;
  if (places === undefined || before === undefined) return locale.positionChange.current(current);
  const count = locale.integerWords(places);
  if (before > now) return places === 1 ? locale.positionChange.gainedOne(current) : locale.positionChange.gainedMany(current, count);
  return locale.positionChange.lost(current, places, count);
}
function finalLapVariants(payload: EventPayload, locale: CalloutLocale): Variants {
  const lap = finiteNumber(payload.lap);
  const total = finiteNumber(payload.totalLaps);
  const counted = lap !== undefined && total !== undefined && Number.isInteger(lap) && Number.isInteger(total) && lap >= 1 && lap === total && total <= 999 ? { lap: locale.integerWords(lap), total: locale.integerWords(total) } : undefined;
  return locale.finalLap(counted);
}
const fuelVariants = (level: "low" | "critical"): EventVariants => (payload, locale) => {
  const lines = locale.fuel[level];
  const remaining = finiteNumber(payload.remainingLaps);
  const phrase = remaining === undefined ? null : lapsPhrase(remaining, locale);
  return phrase ? [...lines.withLaps(phrase), lines.generic[0]] : lines.generic;
};
function raceTimeVariants(payload: EventPayload, locale: CalloutLocale): Variants {
  const minutes = finiteNumber(payload.minutesRemaining);
  if (minutes === undefined || !Number.isInteger(minutes) || minutes < 1 || minutes > 999) return [];
  return locale.raceTime(minutes);
}
const CONTINUATION_GAP_KEY = /^gap-(ahead|behind)-(still|reversed)-(closing|growing)$/;
const gapVariants = (key: (typeof GAP_EVENT_KEYS)[number]): EventVariants => (payload, locale) => {
  const line = locale.gaps[key];
  const gap = gapSpeech(payload, locale);
  return gap ? [line.withGap(gap), ...line.generic] : line.generic;
};
function battleAheadVariants(payload: EventPayload, locale: CalloutLocale): Variants {
  return locale.battleAhead(finiteNumber(payload.carCount) === 3, gapSpeech(payload, locale));
}
const hazardDistance = (payload: EventPayload, locale: CalloutLocale): string | undefined => {
  const metres = finiteNumber(payload.distanceM);
  if (metres === undefined || metres <= 0) return undefined;
  const words = locale.integerWords(Math.max(50, Math.round(metres / 50) * 50));
  return words || undefined;
};
const incidentCorner = (payload: EventPayload): string | undefined =>
  typeof payload.corner === "string" && payload.corner.trim() ? payload.corner.trim() : undefined;
function incidentCrashVariants(payload: EventPayload, locale: CalloutLocale): Variants {
  return locale.incident.crash(payload.ahead === true, incidentCorner(payload));
}
function incidentPileupVariants(payload: EventPayload, locale: CalloutLocale): Variants {
  const count = finiteNumber(payload.carCount);
  const involved = count !== undefined && Number.isInteger(count) && count >= 2 ? locale.integerWords(count) : "";
  return locale.incident.pileup(payload.ahead === true, incidentCorner(payload), involved);
}
function hazardStoppedVariants(payload: EventPayload, locale: CalloutLocale): Variants {
  if ((finiteNumber(payload.carCount) ?? 1) >= 2) return locale.hazards.stoppedMany;
  return locale.hazards.stopped(hazardDistance(payload, locale));
}
function hazardSlowVariants(payload: EventPayload, locale: CalloutLocale): Variants {
  return locale.hazards.slow(hazardDistance(payload, locale));
}
function fuelSaveVariants(payload: EventPayload, locale: CalloutLocale): Variants {
  const reserve = finiteNumber(payload.reserveLaps);
  const shortfall = reserve !== undefined && reserve < 0 ? lapsPhrase(-reserve, locale, Math.ceil) : null;
  return locale.fuel.save(shortfall ?? undefined);
}
function fuelToFinishVariants(payload: EventPayload, locale: CalloutLocale): Variants {
  const reserve = finiteNumber(payload.reserveLaps);
  const spare = reserve !== undefined && reserve >= 1 ? lapsPhrase(reserve, locale) : null;
  return locale.fuel.toFinish(spare ?? undefined);
}

function planSummary(payload: EventPayload, locale: CalloutLocale): string | undefined {
  const stops = finiteNumber(payload.remainingStops);
  if (stops === undefined || !Number.isInteger(stops) || stops < 0 || stops > 99) return undefined;
  const lap = finiteNumber(payload.nextStopLap);
  return locale.plan.summary(stops, stops > 0 && lap !== undefined && Number.isInteger(lap) && lap >= 1 && lap <= 999 ? lap : undefined);
}
function raceFinishedVariants(payload: EventPayload, locale: CalloutLocale): Variants {
  const position = positionWords(payload.position, locale);
  return position ? locale.raceFinished.withPosition(position) : locale.raceFinished.generic;
}
const planVariants = (key: (typeof PLAN_EVENT_KEYS)[number]): EventVariants => (payload, locale) => {
  const leads = locale.plan.leads[key];
  const summary = planSummary(payload, locale);
  return summary ? leads.map((lead) => `${lead} ${summary}`) : leads;
};

const RACE_ENGINEER_EVENT_VARIANTS: Readonly<Record<string, EventVariants>> = {
  ...Object.fromEntries(FIXED_EVENT_KEYS.map((key): [string, EventVariants] => [key, (_payload, locale) => locale.fixed[key]])),
  ...Object.fromEntries(PLAN_EVENT_KEYS.map((key): [string, EventVariants] => [key, planVariants(key)])),
  ...Object.fromEntries(GAP_EVENT_KEYS.map((key): [string, EventVariants] => [key, gapVariants(key)])),
  "position-changed": positionVariants,
  "final-lap": finalLapVariants,
  "fuel-low": fuelVariants("low"),
  "fuel-critical": fuelVariants("critical"),
  "race-finished": raceFinishedVariants,
  "battle-ahead": battleAheadVariants,
  "hazard-stopped-ahead": hazardStoppedVariants,
  "hazard-slow-ahead": hazardSlowVariants,
  "incident-crash": incidentCrashVariants,
  "incident-pileup": incidentPileupVariants,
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
function encourageLap(lapText: string, improvement: unknown, seed: string | undefined, locale: CalloutLocale): string {
  const { personalBest, fasterPrefix, fasterSuffix } = locale.encouragement;
  if (improvement === "personal-best") return `${pickVariant(personalBest, seed, "lap-improvement/personal-best")} ${lapText}`;
  if (improvement !== "faster") return lapText;
  switch (pickVariant(FASTER_LAP_PLACEMENTS, seed, "lap-improvement/faster/placement")) {
    case "prefix": return `${pickVariant(fasterPrefix, seed, "lap-improvement/faster/prefix")} ${lapText}`;
    case "suffix": return `${lapText} ${pickVariant(fasterSuffix, seed, "lap-improvement/faster/suffix")}`;
    case "none": return lapText;
  }
}
const CLEAR_FLAG_TRANSITIONS: Readonly<Record<string, true>> = { "green>none": true, "none>green": true };
export function renderRaceEngineerEvent(event: RaceEngineerTriggerEventV1, options: { voiceMode?: LiveEngineerVoiceModeV1; seed?: string; contextFree?: boolean; language?: LiveEngineerCalloutLanguage } = {}): LiveEngineerRenderedSpeech | null {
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
    const variants = "part" in signal && signal.part ? locale.damage.stage[level](locale.damage.parts[signal.part as DamagePart]) : level === 1 && "lines" in signal ? locale.damage.lines[signal.component as DamageLineComponent] : undefined;
    if (!variants?.length) return null;
    return {
      textKey: `live_engineer_damage_${component}`,
      text: pickVariant(variants, options.seed, `damage/${component}/${level}`),
      segmentIds: [`race-engineer.damage-${DAMAGE_STAGE_SEGMENT[level]}${component}`],
      voiceMode: options.voiceMode ?? "automatic",
    };
  }
  const minutes = event.payload.minutesRemaining;
  const isRaceTime = event.eventKey === "race-time-remaining";
  const speechKey = isRaceTime
    ? typeof minutes === "number" && [15, 10, 5, 2, 1].includes(minutes)
      ? `race-time-${minutes}-${minutes === 1 ? "minute" : "minutes"}` : ""
    // Adopting a recalculated plan activates a new plan, so it shares the plan-set line.
    : event.eventKey === "plan-adopted" ? "plan-switched"
      : event.eventKey === "race-finished" && [1, 2, 3].includes(event.payload.position as number) ? `race-finished-p${event.payload.position}` : options.contextFree && CONTINUATION_GAP_KEY.test(event.eventKey) ? `${event.eventKey}-explicit` : event.eventKey;
  const variants = isRaceTime ? (speechKey ? raceTimeVariants(event.payload, locale) : []) : (Object.hasOwn(RACE_ENGINEER_EVENT_VARIANTS, speechKey) ? RACE_ENGINEER_EVENT_VARIANTS[speechKey]!(event.payload, locale) : []);
  if (!variants.length) return null;
  const flagCallout = event.eventKey === "flag-change" ? FLAG_CALLOUTS[String(event.payload.current ?? "").toLowerCase()] : undefined;
  const text = pickVariant(flagCallout ? locale.flags[flagCallout.flag] : variants, options.seed, speechKey);
  const voiceMode = options.voiceMode ?? "automatic";
  if (speechKey === "pit-this-lap" || speechKey === "pit-pit-pit") return { textKey: `live_engineer_${speechKey}`, text, segmentIds: [], voiceMode };
  const segmentId = flagCallout ? `race-engineer.${flagCallout.segment}` : `race-engineer.${speechKey}`;
  const lapTimeMs = event.eventKey === "lap-completed" ? finiteNumber(event.payload.lapTimeMs) ?? (finiteNumber(event.payload.time) !== undefined ? Math.round(finiteNumber(event.payload.time)! * 1000) : undefined) : undefined;
  if (lapTimeMs !== undefined) {
    const lap = renderLapTime(lapTimeMs, options.seed, { language: options.language });
    if (lap.segmentIds.length) return { textKey: `live_engineer_${event.eventKey}`, text: encourageLap(lap.text, event.payload.improvement, options.seed, locale), segmentIds: lap.segmentIds, voiceMode };
  }
  return { textKey: `live_engineer_${event.eventKey}`, text, segmentIds: [segmentId], voiceMode };
}
export { scopeTitle };
