import type { OpponentPaceRenderParametersV1, OpponentPaceTextKeyV1, LiveEngineerVoiceModeV1 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import fullLineCatalog from "@raceiq/live-engineer-core/contracts/full-lines.json";
import damageCallouts from "@raceiq/live-engineer-core/contracts/damage-callouts.json";
import type { RaceEngineerTriggerEventV1 } from "./race-engineer-triggers/contracts";
import type { SpotterStateV1 } from "@raceiq/live-engineer-core/contracts/spotter-contracts";

export interface LiveEngineerRenderedSpeech {
  textKey: string;
  text: string;
  segmentIds: readonly string[];
  voiceMode: LiveEngineerVoiceModeV1;
}

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"] as const;
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"] as const;
const DIGITS = ONES.slice(0, 10);
const textKeyFor = (relation: OpponentPaceRenderParametersV1["relation"]): OpponentPaceTextKeyV1 => ({
  "fastest-in-class": "live_engineer_opponent_fastest",
  "setting-race-pace": "live_engineer_opponent_setting_race_pace",
  "within-class-pace": "live_engineer_opponent_within_pace",
  "off-class-pace": "live_engineer_opponent_off_pace",
  "outlier-lap": "live_engineer_opponent_outlier",
}[relation] as OpponentPaceTextKeyV1);
const scopeWord = (scope: OpponentPaceRenderParametersV1["scope"]): "class" | "overall" => scope === "class" ? "class" : "overall";
const scopeTitle = (scope: OpponentPaceRenderParametersV1["scope"]): string => scope === "class" ? "Class" : "Overall";

function integerWords(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 999) return "";
  if (value < 20) return ONES[value]!;
  if (value < 100) return value % 10 ? `${TENS[Math.floor(value / 10)]}-${ONES[value % 10]}` : TENS[value / 10]!;
  const remainder = value % 100;
  return `${ONES[Math.floor(value / 100)]} hundred${remainder ? ` ${integerWords(remainder)}` : ""}`;
}
function atomIntegerSegmentIds(value: number): string[] {
  if (value < 20) return [`number.atom.${ONES[value]}`];
  return [`number.atom.${TENS[Math.floor(value / 10)]}`, ...(value % 10 ? [`number.atom.${ONES[value % 10]}`] : [])];
}
function integerSegmentIds(value: number): string[] {
  if (!Number.isInteger(value) || value < 0 || value > 999) return [];
  if (value < 100) return [`number.integer.${value}`];
  const remainder = value % 100;
  return [`number.atom.${ONES[Math.floor(value / 100)]}`, "number.atom.hundred", ...(remainder ? atomIntegerSegmentIds(remainder) : [])];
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
const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function deltaSpeech(deltaMs: number): string | null {
  if (!Number.isFinite(deltaMs) || deltaMs < 0 || deltaMs > 999_000) return null;
  const tenths = Math.floor((deltaMs + 50) / 100);
  if (tenths === 0) return "under a tenth";
  if (tenths === 1) return "a tenth";
  if (tenths === 5) return "half a second";
  if (tenths < 10) return `${ONES[tenths]} tenths`;
  if (tenths === 10) return "a second";
  const whole = Math.floor(tenths / 10);
  const fraction = tenths % 10;
  return fraction ? `${integerWords(whole)} point ${DIGITS[fraction]} seconds` : `${integerWords(whole)} seconds`;
}
const deltaFallback = (deltaMs: number): string => `${(Math.abs(deltaMs) / 1000).toFixed(1)} seconds`;

function lapsPhrase(laps: number, round: (value: number) => number = Math.floor): string | null {
  if (!Number.isFinite(laps) || laps < 0 || laps >= 1000) return null;
  if (laps < 1) return "less than a lap";
  const whole = round(laps);
  return whole === 1 ? "about one lap" : `about ${integerWords(whole)} laps`;
}

export function renderOpponentPaceText(parameters: OpponentPaceRenderParametersV1, voiceMode: LiveEngineerVoiceModeV1 = "automatic", seed?: string): string {
  void voiceMode;
  const scope = scopeWord(parameters.scope);
  const delta = deltaSpeech(Math.abs(parameters.deltaMs)) ?? deltaFallback(parameters.deltaMs);
  const choose = (variants: readonly string[]) => pickVariant(variants, seed, `pace/${parameters.relation}/${parameters.scope}`);
  switch (parameters.relation) {
    case "fastest-in-class": return parameters.scope === "class"
      ? choose(["Fastest in class.", "You're fastest in class.", "Quickest in class."])
      : choose(["Fastest overall.", "You're fastest overall.", "Quickest overall."]);
    case "setting-race-pace": return choose(["You're setting the race pace.", "You're setting the pace.", "Race pace is yours."]);
    case "within-class-pace": return choose([`You're ${delta} from ${scope} pace.`, `${capitalize(delta)} from ${scope} pace.`, `You're ${delta} off ${scope} pace.`]);
    case "off-class-pace": return choose([`Your lap was ${delta} off ${scope} pace.`, `${capitalize(delta)} off ${scope} pace that lap.`, `That lap was ${delta} off ${scope} pace.`]);
    case "outlier-lap": return choose([`That lap was ${delta} off ${scope} pace.`, `Your lap was ${delta} off ${scope} pace.`, `${capitalize(delta)} off ${scope} pace that lap.`]);
  }
}

const spokenSeconds = (seconds: number, hasMinutes: boolean): string => {
  if (!hasMinutes) return integerWords(seconds);
  return seconds < 10 ? `oh ${integerWords(seconds)}` : integerWords(seconds);
};
function spokenLapTime(spokenMs: number): { text: string; minutes: number; seconds: number; tenth: number } {
  const minutes = Math.floor(spokenMs / 60_000);
  const remainder = spokenMs % 60_000;
  const seconds = Math.floor(remainder / 1000);
  const tenth = Math.floor((remainder % 1000) / 100);
  const minuteWords = minutes === 0 ? "" : minutes <= 9 ? integerWords(minutes) : `${integerWords(minutes)} minutes`;
  if (minutes > 0 && seconds === 0 && tenth === 0) return { text: `${integerWords(minutes)} minute${minutes === 1 ? "" : "s"} flat`, minutes, seconds, tenth };
  if (minutes === 0 && seconds === 0) return { text: `point ${DIGITS[tenth]}`, minutes, seconds, tenth };
  if (seconds === 0) return { text: `${integerWords(minutes)} minute${minutes === 1 ? "" : "s"} point ${DIGITS[tenth]}`, minutes, seconds, tenth };
  const secondsWords = spokenSeconds(seconds, minutes > 0);
  const tail = tenth ? `point ${DIGITS[tenth]}` : "flat";
  return { text: [minuteWords, secondsWords, tail].filter(Boolean).join(" "), minutes, seconds, tenth };
}

export function renderLapTime(ms: number, seedOption?: SeedOption): LiveEngineerRenderedSpeech {
  const voiceMode = "automatic" as const;
  if (!Number.isInteger(ms) || ms < 1 || ms > 59_999_999) return { textKey: "live_engineer_exact_lap_time", text: "", segmentIds: [], voiceMode };
  const spokenMs = Math.max(100, Math.floor((ms + 50) / 100) * 100);
  const { text: spoken, minutes: totalMinutes, seconds, tenth } = spokenLapTime(spokenMs);
  const segmentIds: string[] = ["lap.lead.your-lap-was"];
  if (totalMinutes <= 9) segmentIds.push(`lap.body.${totalMinutes}-${String(seconds).padStart(2, "0")}`);
  else {
    if (totalMinutes < 100) segmentIds.push(`lap.minutes.${totalMinutes}`);
    else segmentIds.push(...integerSegmentIds(totalMinutes).map((id) => id.replace("number.integer.", "number.atom.")), "number.atom.minutes");
    if (seconds) segmentIds.push(`lap.seconds.${String(seconds).padStart(2, "0")}`);
  }
  if (tenth) segmentIds.push(`lap.tenth.${tenth}`);
  else segmentIds.push("lap.tail.flat");
  const text = pickVariant([`Lap time, ${spoken}.`, `Your lap was ${spoken}.`, `That one was ${spoken}.`], seedOf(seedOption), "lap-time");
  return { textKey: "live_engineer_exact_lap_time", text, segmentIds, voiceMode };
}

export function renderOpponentPace(parameters: OpponentPaceRenderParametersV1, options: { voiceMode?: LiveEngineerVoiceModeV1; continuation?: boolean; seed?: string } = {}): LiveEngineerRenderedSpeech {
  const voiceMode = options.voiceMode ?? "automatic";
  const text = renderOpponentPaceText(parameters, voiceMode, options.seed);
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

export function renderOpponentLapPace(parameters: OpponentPaceRenderParametersV1, options: { voiceMode?: LiveEngineerVoiceModeV1; seed?: string } = {}): LiveEngineerRenderedSpeech {
  const voiceMode = options.voiceMode ?? "automatic";
  const deltaMs = Math.abs(parameters.deltaMs);
  if (!deltaMs) return { textKey: "live_engineer_opponent_lap_pace", text: pickVariant(["Same pace as the opponent last lap.", "You matched the opponent last lap."], options.seed, "opponent-lap/same"), segmentIds: ["opponent-lap.same-pace"], voiceMode };
  const number = paceNumber(deltaMs);
  const spoken = deltaSpeech(deltaMs) ?? deltaFallback(deltaMs);
  const opponentFaster = parameters.deltaMs > 0;
  const text = opponentFaster
    ? pickVariant([`Opponent was ${spoken} faster last lap.`, `Opponent was ${spoken} quicker last lap.`, `They were ${spoken} faster last lap.`], options.seed, "opponent-lap/opponent")
    : pickVariant([`You were ${spoken} faster last lap.`, `You were ${spoken} quicker last lap.`, `You had ${spoken} on them last lap.`], options.seed, "opponent-lap/you");
  return { textKey: "live_engineer_opponent_lap_pace", text, segmentIds: number ? [`opponent-lap.lead.${opponentFaster ? "opponent-was" : "you-were"}`, ...number.segmentIds, `opponent-lap.tail.${number.singular ? "second" : "seconds"}-faster-last-lap`] : [], voiceMode };
}

export type LiveEngineerPreviewLine = "tires-cold" | "tires-optimal" | "pit-this-lap" | "pit-pit-pit";
const PREVIEW_LINE_IDS: readonly LiveEngineerPreviewLine[] = ["tires-cold", "tires-optimal", "pit-this-lap", "pit-pit-pit"];
const PREVIEW_LINES = Object.fromEntries(PREVIEW_LINE_IDS.map((lineId) => [lineId, fullLineCatalog.find((entry) => entry.lineId === lineId)?.spokenText ?? ""])) as Record<LiveEngineerPreviewLine, string>;
export function renderPreviewLine(lineId: LiveEngineerPreviewLine): { lineId: LiveEngineerPreviewLine; text: string } { return { lineId, text: PREVIEW_LINES[lineId] }; }

const SPOTTER_TEXT: Readonly<Record<SpotterStateV1, string>> = {
  clear: "Clear.",
  "car-left": "Car left.",
  "car-right": "Car right.",
  "still-there": "Still there.",
  "three-wide-left": "Three wide, left.",
  "three-wide-right": "Three wide, right.",
  "clear-left": "Clear left.",
  "clear-right": "Clear right.",
};
export const SPOTTER_PHRASES: readonly string[] = [...Object.values(SPOTTER_TEXT), `${SPOTTER_TEXT["car-left"]} ${SPOTTER_TEXT["car-right"]}`];
export function renderSpotter(state: SpotterStateV1): LiveEngineerRenderedSpeech {
  return { textKey: `live_engineer_spotter_${state.replaceAll("-", "_")}`, text: SPOTTER_TEXT[state], segmentIds: state === "clear" ? [] : [`spotter.${state}`], voiceMode: "automatic" };
}

const SENTENCE_JOINERS = [" ", ", and ", "; "] as const;
const LOWERCASEABLE_START = /^[A-Z][a-z']+\b/;
export function composeRadioMessage(parts: readonly LiveEngineerRenderedSpeech[], seed?: string, joining: "spoken" | "plain" = "spoken"): LiveEngineerRenderedSpeech {
  if (parts.length === 0) return { textKey: "", text: "", segmentIds: [], voiceMode: "automatic" };
  if (parts.length === 1) return parts[0]!;
  const segmentIds = parts.flatMap((part) => part.segmentIds);
  const spoken = parts.map((part) => part.text.trim()).filter(Boolean);
  let text = spoken[0] ?? "";
  for (let index = 1; index < spoken.length; index += 1) {
    const next = spoken[index]!;
    const joiner = joining === "spoken" && LOWERCASEABLE_START.test(next) ? pickVariant(SENTENCE_JOINERS, seed, `compose/${index}`) : " ";
    if (joiner === " ") text = `${text} ${next}`;
    else text = `${text.replace(/[.!?]+$/, "")}${joiner}${next.charAt(0).toLowerCase()}${next.slice(1)}`;
  }
  return { textKey: parts[0]!.textKey, text, segmentIds, voiceMode: parts[0]!.voiceMode };
}

export function formatLapTime(ms: number): string { return `${(ms / 1000).toFixed(3)}`; }

type EventPayload = Readonly<Record<string, unknown>>;
type EventVariants = (payload: EventPayload) => readonly string[];
const finiteNumber = (value: unknown): number | undefined => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const positionWords = (value: unknown): string | undefined => {
  const position = finiteNumber(value);
  return position !== undefined && Number.isInteger(position) && position >= 1 && position <= 999 ? `P ${integerWords(position)}` : undefined;
};
const present = (...variants: readonly (string | undefined)[]): readonly string[] => variants.filter((variant): variant is string => variant !== undefined);
const fixed = (...variants: readonly string[]): EventVariants => () => variants;
const gapSpeech = (payload: EventPayload): string | undefined => {
  const gap = finiteNumber(payload.gapSeconds);
  return gap !== undefined && gap > 0 ? deltaSpeech(gap * 1000) ?? undefined : undefined;
};

function positionVariants(payload: EventPayload): readonly string[] {
  const current = positionWords(payload.position);
  if (!current) return ["Position changed.", "Position change."];
  const now = finiteNumber(payload.position)!;
  const before = finiteNumber(payload.previous) ?? finiteNumber(payload.previousPosition);
  const places = before !== undefined && Number.isInteger(before) && before >= 1 && before !== now ? Math.abs(before - now) : undefined;
  if (places === undefined || before === undefined) return [`${current}.`, `You're ${current} now.`, `Now ${current}.`];
  const count = integerWords(places);
  if (before > now) return places === 1
    ? [`Nice pass, ${current}. Now try to gap him.`, `Good pass, up to ${current}. Now build a gap.`, `Great move, ${current}. Now pull a gap on him.`, `Nice pass, ${current}. Keep pushing.`, `Good move, up to ${current}. Keep pushing.`]
    : [`Gained ${count} places, ${current}. Great work, now build a gap.`, `Up ${count}, ${current}. Nice driving, now pull away.`, `${current}, up ${count}. Brilliant, now try to gap them.`];
  return [`Lost ${places === 1 ? "a place" : `${count} places`}, ${current}.`, `Down to ${current}.`, `${current}, down ${count}.`];
}
function finalLapVariants(payload: EventPayload): readonly string[] {
  const lap = finiteNumber(payload.lap);
  const total = finiteNumber(payload.totalLaps);
  const counted = lap !== undefined && total !== undefined && Number.isInteger(lap) && Number.isInteger(total) && lap >= 1 && lap === total && total <= 999 ? `Final lap, lap ${integerWords(lap)} of ${integerWords(total)}.` : undefined;
  return present("Final lap.", "Last lap, bring it home.", counted ?? "This is the last lap.");
}
function fuelVariants(base: readonly [string, string, string], laps: (n: string) => readonly [string, string]): EventVariants {
  return (payload) => {
    const remaining = finiteNumber(payload.remainingLaps);
    const phrase = remaining === undefined ? null : lapsPhrase(remaining);
    return phrase ? [...laps(phrase), base[0]] : base;
  };
}
function raceTimeVariants(payload: EventPayload): readonly string[] {
  const minutes = finiteNumber(payload.minutesRemaining);
  if (minutes === undefined || !Number.isInteger(minutes) || minutes < 1 || minutes > 999) return [];
  const word = capitalize(integerWords(minutes));
  const unit = minutes === 1 ? "minute" : "minutes";
  return [`${word} ${unit} remaining.`, `${word} ${unit} to go.`, `${word} ${unit} left.`];
}
function gapVariants(withGap: (gap: string) => string, generic: readonly [string, string]): EventVariants {
  return (payload) => {
    const gap = gapSpeech(payload);
    return present(gap ? withGap(gap) : undefined, ...generic);
  };
}
function fuelSaveVariants(payload: EventPayload): readonly string[] {
  const reserve = finiteNumber(payload.reserveLaps);
  const shortfall = reserve !== undefined && reserve < 0 ? lapsPhrase(-reserve, Math.ceil) : null;
  return present(shortfall ? `At this consumption you're ${shortfall} short on fuel.` : undefined, "At this consumption, you'll need more fuel to finish.", "You need to save fuel to make the finish.");
}
function fuelToFinishVariants(payload: EventPayload): readonly string[] {
  const reserve = finiteNumber(payload.reserveLaps);
  const spare = reserve !== undefined && reserve >= 1 ? lapsPhrase(reserve) : null;
  return present(spare ? `You have enough fuel to finish, ${spare} spare.` : undefined, "You now have enough fuel to finish at this consumption.", "Fuel is good to the finish.");
}

function planSummary(payload: EventPayload): string | undefined {
  const stops = finiteNumber(payload.remainingStops);
  if (stops === undefined || !Number.isInteger(stops) || stops < 0 || stops > 99) return undefined;
  if (stops === 0) return "No more stops, run to the finish.";
  const count = stops === 1 ? "One stop" : `${capitalize(integerWords(stops))} stops`;
  const lap = finiteNumber(payload.nextStopLap);
  const box = lap !== undefined && Number.isInteger(lap) && lap >= 1 && lap <= 999 ? `, box on lap ${integerWords(lap)}` : "";
  return `${count}${box}.`;
}
function raceFinishedVariants(payload: EventPayload): readonly string[] {
  const position = positionWords(payload.position);
  if (!position) return ["Checkered flag, that's the race.", "That's the flag, race over.", "Race over, bring it home.", "Checkered flag, good effort out there."];
  return [
    `Checkered flag. You finish ${position}.`,
    `That's the flag, ${position}.`,
    `Race over, you're ${position}. Good effort.`,
    `${position} at the line. We'll go again next time.`,
    `Checkered flag, ${position}. Bring it home.`,
  ];
}
function planVariants(...leads: readonly [string, string, string]): EventVariants {
  return (payload) => {
    const summary = planSummary(payload);
    return summary ? leads.map((lead) => `${lead} ${summary}`) : leads;
  };
}

const RACE_ENGINEER_EVENT_VARIANTS: Readonly<Record<string, EventVariants>> = {
  "position-changed": positionVariants,
  "pre-lights": fixed("Get ready for the start.", "Start procedure, stay focused.", "Almost time. Get ready."),
  "green-flag": fixed("Green flag.", "We're green.", "Green, green, green."),
  "final-lap": finalLapVariants,
  "lap-completed": fixed("Lap done.", "Lap complete.", "That's the lap."),
  "lap-invalidated": fixed("Lap invalidated.", "That lap won't count.", "Lap deleted."),
  "opponent-lap-completed": fixed("Opponent completed a lap.", "Opponent just crossed the line."),
  "multiclass-traffic": fixed("Multiclass traffic ahead.", "Traffic ahead, different class.", "Heads up, multiclass traffic ahead."),
  "penalty-issued": fixed("Penalty issued.", "You've picked up a penalty.", "We have a penalty."),
  "replacement-plan-created": planVariants("New plan created.", "We've built a new plan.", "New strategy ready."),
  "plan-switched": planVariants("New plan set.", "Switching to the new plan.", "New plan is active."),
  "auto-plan-ready": planVariants("We have a strategy now.", "Strategy is ready.", "We've worked out a strategy."),
  "strategy-pending": fixed("We'll monitor the car and come up with a strategy.", "Just drive fast, I'll let you know when we have a strategy.", "Focus on driving, I'll let you know if the strategy changes."),
  "fuel-low": fuelVariants(["Fuel is low.", "Fuel is getting low.", "Fuel is low, watch it."], (laps) => [`Fuel is low, ${laps} left.`, `Fuel is getting low, ${laps} left.`]),
  "fuel-critical": fuelVariants(["Fuel is critical.", "Fuel critical.", "Fuel is critical."], (laps) => [`Fuel is critical, ${laps} left.`, `Fuel critical, ${laps} left.`]),
  "flag-change": fixed("Flag changed.", "Flag change."),
  "pit-this-lap": fixed(PREVIEW_LINES["pit-this-lap"], "Box this lap."),
  "pit-pit-pit": fixed(PREVIEW_LINES["pit-pit-pit"]),
  "tyres-cold": fixed("Tires are cold.", "Tires are still cold, be careful.", "Tires are cold, build some heat."),
  "tyres-hot": fixed("Tires are hot.", "Tires are running hot.", "Watch it, tires are hot."),
  "tyres-cooking": fixed("Tires are overheating.", "Tires are cooking.", "You're overheating the tires."),
  "water-temperature-hot": fixed("Water temperature is high.", "Water temp is high.", "Watch the water temperature, it's high."),
  "water-temperature-clear": fixed("Water temperature is clear.", "Water temperature is back to normal."),
  "rain-changed": fixed("Rain conditions changed.", "Rain is changing.", "The rain has changed."),
  "session-ended": fixed("Session finished.", "That's the session.", "Session is over."),
  "race-finished-p1": fixed(
    "Get in there! P one, you've won it!",
    "That's the win! P one, brilliant drive!",
    "Yes! P one! What a race!",
    "Winner! P one, absolutely mega.",
    "You've done it, P one! Take a bow.",
    "Checkered flag and the win is yours. P one!",
    "Race win! Fantastic job out there.",
    "P one, P one! Perfect drive, mate.",
  ),
  "race-finished-p2": fixed(
    "P two, great drive. Second place.",
    "Checkered flag, P two. Strong result.",
    "P two at the line. Good job.",
    "Second place, P two. Solid points today.",
    "P two, so close. Great effort.",
    "That's P two. Good race, well driven.",
    "P two, on the podium. Nice work.",
  ),
  "race-finished-p3": fixed(
    "P three, that's a podium! Well done.",
    "Podium! P three at the flag.",
    "P three, on the podium. Nice work.",
    "Third place, P three. Good fight.",
    "P three, we'll take that podium.",
    "That's P three, a podium finish. Great job.",
    "P three at the line. Champagne for you.",
  ),
  "race-finished": raceFinishedVariants,
  "gap-ahead-closing": gapVariants((gap) => `You're closing on the car ahead, ${gap} gap.`, ["You're closing the gap to the car ahead.", "Closing on the car ahead."]),
  "gap-ahead-growing": gapVariants((gap) => `The car ahead is pulling away, ${gap} gap.`, ["The car ahead is pulling away.", "Car ahead is getting away."]),
  "gap-behind-closing": gapVariants((gap) => `The car behind is closing, ${gap} gap.`, ["The car behind is closing in.", "Car behind is closing."]),
  "gap-behind-growing": gapVariants((gap) => `You're pulling away, ${gap} to the car behind.`, ["You're pulling away from the car behind.", "Car behind is dropping back."]),
  "driver-changed": fixed("An opponent has changed drivers.", "Driver swap for an opponent."),
  "fuel-save-required": fuelSaveVariants,
  "fuel-to-finish": fuelToFinishVariants,
  "pace-update": fixed("Your pace is looking good.", "Pace is looking good, keep it up.", "Good pace this lap, keep it going."),
  "push-now": fixed("Closing laps. Fuel looks good. Push now.", "Fuel is good. Push now.", "Fuel is fine, time to push."),
  "drs-open": fixed("DRS is open.", "DRS open."), "drs-closed": fixed("DRS is closed.", "DRS closed."),
};
const MECHANICAL_FLAG_CALLOUT = { variants: ["Mechanical flag. Box this lap for repairs."], segment: "mechanical-flag" } as const;
const FLAG_CALLOUTS: Readonly<Record<string, { variants: readonly string[]; segment: string }>> = {
  black: { variants: ["Black flag. Black flag."], segment: "black-flag" },
  blue: { variants: ["Blue flag.", "Blue flag, faster car behind."], segment: "blue-flag" },
  green: { variants: ["Green flag.", "We're green."], segment: "green-flag" },
  yellow: { variants: ["Yellow flag.", "Yellow flag, take care."], segment: "yellow-flag" },
  red: { variants: ["Red flag."], segment: "red-flag" },
  white: { variants: ["White flag, slow car ahead.", "Slow car ahead, white flag."], segment: "white-flag" },
  checkered: { variants: ["Checkered flag.", "That's the checkered flag."], segment: "checkered-flag" },
  penalty: { variants: ["Penalty flag shown.", "Penalty flag."], segment: "penalty-flag" },
  black_white: { variants: ["Black and white flag. That's a warning, keep it clean.", "Black and white flag, you've been warned. Watch the track limits.", "Warning flag, black and white. Clean it up."], segment: "black-white-flag" },
  red_yellow_stripes: { variants: ["Slippery track ahead, red and yellow flag.", "Red and yellow flag, surface is slippery. Take care.", "Watch it, slippery surface ahead."], segment: "red-yellow-stripes-flag" },
  orange: MECHANICAL_FLAG_CALLOUT, orange_circle: MECHANICAL_FLAG_CALLOUT, repair: MECHANICAL_FLAG_CALLOUT,
  none: { variants: ["Flags cleared.", "Flags are clear.", "No more flags."], segment: "flags-cleared" },
};
const damageCalloutsByComponent = new Map(damageCallouts.map((signal) => [signal.component, signal]));
const DAMAGE_STAGE_SEGMENT = { 1: "", 2: "heavy-", 3: "severe-" } as const;
const DAMAGE_STAGE_VARIANTS: Readonly<Record<1 | 2 | 3, (part: string) => readonly string[]>> = {
  1: (part) => [
    `The ${part} has taken a small hit, we should be fine to continue.`,
    `Bit of damage to the ${part}, nothing serious.`,
    `Light damage to the ${part}. Should be fine to keep going.`,
    `Small knock to the ${part}. Nothing to worry about.`,
    `The ${part} picked up a little damage, carry on.`,
    `Minor damage to the ${part}, we're okay.`,
    `The ${part} took a light hit. Keep pushing.`,
    `A touch of damage on the ${part}, it's fine.`,
    `We've got a scrape on the ${part}, nothing major.`,
    `The ${part} has a bit of damage, keep going.`,
  ],
  2: (part) => [
    `The ${part} is looking quite bad.`,
    `The ${part} has taken a big hit.`,
    `That's heavy damage to the ${part}.`,
    `The ${part} is in rough shape now.`,
    `Big hit on the ${part}, you'll feel that.`,
    `The ${part} is damaged quite badly, manage it.`,
    `Heavy damage on the ${part}, take it easy.`,
    `The ${part} doesn't look good, we're losing performance.`,
    `That's a lot of damage to the ${part}.`,
    `The ${part} is hurting, look after it.`,
  ],
  3: (part) => [
    `The ${part} is badly damaged. Box for repairs.`,
    `The ${part} is in a bad way. We need to box.`,
    `Big damage to the ${part}. Box this lap if you can.`,
    `The ${part} is wrecked. Box, box.`,
    `Serious damage to the ${part}. We have to repair it.`,
    `The ${part} is gone. Bring it in for repairs.`,
    `Critical damage on the ${part}. Box when safe.`,
    `The ${part} is destroyed. Pit this lap.`,
    `Severe damage to the ${part}. We need to fix it now.`,
    `The ${part} won't last like that. Box for repairs.`,
  ],
};
const PERSONAL_BEST_PREFIXES = ["Personal best!", "New best lap, great driving!", "Brilliant, fastest yet!"] as const;
const FASTER_LAP_PREFIXES = ["Nice, that's quicker.", "Good, faster lap.", "Keep pushing, that's quicker."] as const;
const FASTER_LAP_SUFFIXES = ["That's quicker.", "Good work, keep pushing.", "Better, keep it coming."] as const;
const FASTER_LAP_PLACEMENTS = ["prefix", "suffix", "none"] as const;
function encourageLap(lapText: string, improvement: unknown, seed: string | undefined): string {
  if (improvement === "personal-best") return `${pickVariant(PERSONAL_BEST_PREFIXES, seed, "lap-improvement/personal-best")} ${lapText}`;
  if (improvement !== "faster") return lapText;
  switch (pickVariant(FASTER_LAP_PLACEMENTS, seed, "lap-improvement/faster/placement")) {
    case "prefix": return `${pickVariant(FASTER_LAP_PREFIXES, seed, "lap-improvement/faster/prefix")} ${lapText}`;
    case "suffix": return `${lapText} ${pickVariant(FASTER_LAP_SUFFIXES, seed, "lap-improvement/faster/suffix")}`;
    case "none": return lapText;
  }
}
const CLEAR_FLAG_TRANSITIONS: Readonly<Record<string, true>> = { "green>none": true, "none>green": true };
export function renderRaceEngineerEvent(event: RaceEngineerTriggerEventV1, options: { voiceMode?: LiveEngineerVoiceModeV1; seed?: string } = {}): LiveEngineerRenderedSpeech | null {
  // Pit lane entry and exit are things the driver just did; announcing them adds no actionable information.
  if (event.eventKey === "pit-entry" || event.eventKey === "pit-exit") return null;
  // Green and clear tell the driver the same thing; announcing one right after the other is noise.
  if (event.eventKey === "flag-change" && Object.hasOwn(CLEAR_FLAG_TRANSITIONS, `${String(event.payload.previous ?? "")}>${String(event.payload.current ?? "")}`.toLowerCase())) return null;
  if (event.eventKey === "damage-reported") {
    const component = event.payload.component;
    const level = event.payload.level;
    const signal = typeof component === "string" ? damageCalloutsByComponent.get(component) : undefined;
    if (!signal || (level !== 1 && level !== 2 && level !== 3)) return null;
    const variants = "part" in signal && signal.part ? DAMAGE_STAGE_VARIANTS[level as 1 | 2 | 3]?.(signal.part) : level === 1 && "lines" in signal ? signal.lines : undefined;
    if (!variants?.length) return null;
    return {
      textKey: `live_engineer_damage_${component}`,
      text: pickVariant(variants, options.seed, `damage/${component}/${level}`),
      segmentIds: [`race-engineer.damage-${DAMAGE_STAGE_SEGMENT[level as 1 | 2 | 3]}${component}`],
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
      : event.eventKey === "race-finished" && [1, 2, 3].includes(event.payload.position as number) ? `race-finished-p${event.payload.position}` : event.eventKey;
  const variants = isRaceTime ? (speechKey ? raceTimeVariants(event.payload) : []) : RACE_ENGINEER_EVENT_VARIANTS[speechKey]?.(event.payload) ?? [];
  if (!variants.length) return null;
  const flag = event.eventKey === "flag-change" ? FLAG_CALLOUTS[String(event.payload.current ?? "").toLowerCase()] : undefined;
  const text = pickVariant(flag?.variants ?? variants, options.seed, speechKey);
  const voiceMode = options.voiceMode ?? "automatic";
  if (speechKey === "pit-this-lap" || speechKey === "pit-pit-pit") return { textKey: `live_engineer_${speechKey}`, text, segmentIds: [], voiceMode };
  const segmentId = flag ? `race-engineer.${flag.segment}` : `race-engineer.${speechKey}`;
  const lapTimeMs = event.eventKey === "lap-completed" ? finiteNumber(event.payload.lapTimeMs) ?? (finiteNumber(event.payload.time) !== undefined ? Math.round(finiteNumber(event.payload.time)! * 1000) : undefined) : undefined;
  if (lapTimeMs !== undefined) {
    const lap = renderLapTime(lapTimeMs, options.seed);
    if (lap.segmentIds.length) return { textKey: `live_engineer_${event.eventKey}`, text: encourageLap(lap.text, event.payload.improvement, options.seed), segmentIds: lap.segmentIds, voiceMode };
  }
  return { textKey: `live_engineer_${event.eventKey}`, text, segmentIds: [segmentId], voiceMode };
}
export { scopeTitle };
