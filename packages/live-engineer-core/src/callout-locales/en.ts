import damageCallouts from "@raceiq/live-engineer-core/contracts/damage-callouts.json";
import fullLineCatalog from "@raceiq/live-engineer-core/contracts/full-lines.json";
import { capitalize, fillPart, gapLine, joinWords, present, sectorClearLine, uncapitalize } from "./shared";
import { DAMAGE_LINE_COMPONENTS, DAMAGE_PARTS, type CalloutLocale, type DamageLineComponent, type DamagePart, type PreviewLineId } from "./types";

export const EN_ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"] as const;
export const EN_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"] as const;
const DIGITS = EN_ONES.slice(0, 10);

function integerWords(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 999) return "";
  if (value < 20) return EN_ONES[value]!;
  if (value < 100) return value % 10 ? `${EN_TENS[Math.floor(value / 10)]}-${EN_ONES[value % 10]}` : EN_TENS[value / 10]!;
  const remainder = value % 100;
  return `${EN_ONES[Math.floor(value / 100)]} hundred${remainder ? ` ${integerWords(remainder)}` : ""}`;
}

const previewText = (lineId: PreviewLineId): string => fullLineCatalog.find((entry) => entry.lineId === lineId)?.spokenText ?? "";
const PREVIEW_LINES: Record<PreviewLineId, string> = {
  "tires-cold": previewText("tires-cold"),
  "tires-optimal": previewText("tires-optimal"),
  "pit-this-lap": previewText("pit-this-lap"),
  "pit-pit-pit": previewText("pit-pit-pit"),
};

function damageLinesFor(component: DamageLineComponent): readonly string[] {
  const signal = damageCallouts.find((candidate) => candidate.component === component);
  return signal && "lines" in signal && signal.lines ? signal.lines : [];
}
const damageLines = Object.fromEntries(DAMAGE_LINE_COMPONENTS.map((component) => [component, damageLinesFor(component)] as const)) as Record<DamageLineComponent, readonly string[]>;
const damageParts = Object.fromEntries(DAMAGE_PARTS.map((part) => [part, part])) as Record<DamagePart, string>;

const COUNT_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const word = (count: number): string => COUNT_WORDS[count] ?? String(count);

export const en: CalloutLocale = {
  integerWords,
  digitWords: DIGITS,
  scopeTitle: { class: "Class", overall: "Overall" },
  delta: {
    underTenth: "under a tenth",
    oneTenth: "a tenth",
    half: "half a second",
    tenths: (count) => `${EN_ONES[count]} tenths`,
    oneSecond: "a second",
    seconds: (whole, fraction) => fraction ? `${integerWords(whole)} point ${DIGITS[fraction]} seconds` : `${integerWords(whole)} seconds`,
    fallback: (seconds) => `${seconds} seconds`,
  },
  laps: { lessThanOne: "less than a lap", about: (count) => count === 1 ? "about one lap" : `about ${integerWords(count)} laps` },
  gapTime: (minutes, seconds) => {
    const minuteText = `${integerWords(minutes)} minute${minutes === 1 ? "" : "s"}`;
    return seconds === 0 ? minuteText : `${minuteText} ${integerWords(seconds)} second${seconds === 1 ? "" : "s"}`;
  },
  lapTime: {
    spoken: (minutes, seconds, tenth) => {
      const unit = `minute${minutes === 1 ? "" : "s"}`;
      if (minutes > 0 && seconds === 0 && tenth === 0) return `${integerWords(minutes)} ${unit} flat`;
      if (minutes === 0 && seconds === 0) return `point ${DIGITS[tenth]}`;
      if (seconds === 0) return `${integerWords(minutes)} ${unit} point ${DIGITS[tenth]}`;
      const minuteWords = minutes === 0 ? "" : minutes <= 9 ? integerWords(minutes) : `${integerWords(minutes)} minutes`;
      const secondsWords = minutes > 0 && seconds < 10 ? `oh ${integerWords(seconds)}` : integerWords(seconds);
      const tail = tenth ? `point ${DIGITS[tenth]}` : "flat";
      return [minuteWords, secondsWords, tail].filter(Boolean).join(" ");
    },
    variants: (spoken) => [`Lap time, ${spoken}.`, `Your lap was ${spoken}.`, `That one was ${spoken}.`],
  },
  pace: {
    fastest: { class: ["Fastest in class.", "You're fastest in class.", "Quickest in class."], overall: ["Fastest overall.", "You're fastest overall.", "Quickest overall."] },
    setting: ["You're setting the race pace.", "You're setting the pace.", "Race pace is yours."],
    within: (delta, scope) => [`You're ${delta} from ${scope} pace.`, `${capitalize(delta)} from ${scope} pace.`, `You're ${delta} off ${scope} pace.`],
    off: (delta, scope) => [`Your lap was ${delta} off ${scope} pace.`, `${capitalize(delta)} off ${scope} pace that lap.`, `That lap was ${delta} off ${scope} pace.`],
    outlier: (delta, scope) => [`That lap was ${delta} off ${scope} pace.`, `Your lap was ${delta} off ${scope} pace.`, `${capitalize(delta)} off ${scope} pace that lap.`],
  },
  opponentLap: {
    same: ["Same pace as the opponent last lap.", "You matched the opponent last lap."],
    opponentFaster: (spoken) => [`Opponent was ${spoken} faster last lap.`, `Opponent was ${spoken} quicker last lap.`, `They were ${spoken} faster last lap.`],
    youFaster: (spoken) => [`You were ${spoken} faster last lap.`, `You were ${spoken} quicker last lap.`, `You had ${spoken} on them last lap.`],
  },
  radioCheck: "Radio check.",
  greeting: ["Hey, it's your engineer. I'll be on the radio with you. Let's go racing.", "Radio's live, I've got you. Let's have a good one."],
  engineerQuestion: {
    checking: ["Checking.", "Let me check.", "Stand by, checking now."],
    failures: {
      "no-live-session": "I've got no live data right now.",
      "missing-provider": "I need an AI model first. Pick one in settings.",
      "provider-failed": "Sorry, I couldn't get an answer. Ask me again.",
      timeout: "That took too long. Ask me again.",
      cancelled: "Okay, never mind.",
      "session-changed": "The session changed. Ask me again.",
    },
  },
  previewLines: PREVIEW_LINES,
  spotter: {
    clear: "Clear.",
    "car-left": "Car left.",
    "car-right": "Car right.",
    "still-there": "Still there.",
    "three-wide-left": "Three wide, left.",
    "three-wide-right": "Three wide, right.",
    "clear-left": "Clear left.",
    "clear-right": "Clear right.",
  },
  compose: { joiners: [" ", ", and ", "; "], lowercaseStart: /^[A-Z][a-z']+\b/ },
  position: (value) => `P ${integerWords(value)}`,
  encouragement: {
    personalBest: ["Personal best!", "New best lap, great driving!", "Brilliant, fastest yet!"],
    fasterPrefix: ["Nice, that's quicker.", "Good, faster lap.", "Keep pushing, that's quicker."],
    fasterSuffix: ["That's quicker.", "Good work, keep pushing.", "Better, keep it coming."],
  },
  fixed: {
    "pre-lights": ["Get ready for the start.", "Start procedure, stay focused.", "Almost time. Get ready."],
    "green-flag": ["Green flag.", "We're green.", "Green, green, green."],
    "lap-completed": ["Lap done.", "Lap complete.", "That's the lap."],
    "lap-invalidated": ["Lap invalidated.", "That lap won't count.", "Lap deleted."],
    "track-cut": ["Track limits. Keep it clean.", "You cut the track there. Keep the laps clean.", "That was off track. Stay inside the lines."],
    "opponent-lap-completed": ["Opponent completed a lap.", "Opponent just crossed the line."],
    "multiclass-traffic": ["Multiclass traffic ahead.", "Traffic ahead, different class.", "Heads up, multiclass traffic ahead."],
    "heavy-traffic-ahead": ["Heavy traffic up ahead.", "Traffic building up ahead.", "Heads up, heavy traffic ahead."],
    "penalty-issued": ["Penalty issued.", "You've picked up a penalty.", "We have a penalty."],
    "strategy-pending": ["We'll monitor the car and come up with a strategy.", "Just drive fast, I'll let you know when we have a strategy.", "Focus on driving, I'll let you know if the strategy changes."],
    "flag-change": ["Flag changed.", "Flag change."],
    "pit-this-lap": [PREVIEW_LINES["pit-this-lap"]],
    "pit-pit-pit": [PREVIEW_LINES["pit-pit-pit"]],
    "tyres-cold": ["Tires are cold.", "Tires are still cold.", "Tires are cold, build some heat."],
    "tyres-hot": ["Tires are hot.", "Tires are running hot.", "Watch it, tires are hot."],
    "tyres-cooking": ["Tires are overheating.", "Tires are cooking.", "You're overheating the tires."],
    "water-temperature-hot": ["Water temperature is high.", "Water temp is high.", "Watch the water temperature, it's high."],
    "water-temperature-clear": ["Water temperature is clear.", "Water temperature is back to normal."],
    "rain-changed": ["Rain conditions changed.", "Rain is changing.", "The rain has changed."],
    "session-ended": ["Session finished.", "That's the session.", "Session is over."],
    "race-finished-p1": [
      "Get in there! P one, you've won it!",
      "That's the win! P one, brilliant drive!",
      "Yes! P one! What a race!",
      "Winner! P one, absolutely mega.",
      "You've done it, P one! Take a bow.",
      "Checkered flag and the win is yours. P one!",
      "Race win! Fantastic job out there.",
      "P one, P one! Perfect drive, mate.",
    ],
    "race-finished-p2": [
      "P two, great drive. Second place.",
      "Checkered flag, P two. Strong result.",
      "P two at the line. Good job.",
      "Second place, P two. Solid points today.",
      "P two, so close. Great effort.",
      "That's P two. Good race, well driven.",
      "P two, on the podium. Nice work.",
    ],
    "race-finished-p3": [
      "P three, that's a podium! Well done.",
      "Podium! P three at the flag.",
      "P three, on the podium. Nice work.",
      "Third place, P three. Good fight.",
      "P three, we'll take that podium.",
      "That's P three, a podium finish. Great job.",
      "P three at the line. Champagne for you.",
    ],
    "driver-changed": ["An opponent has changed drivers.", "Driver swap for an opponent."],
    "push-now": ["Closing laps. Fuel looks good. Push now.", "Fuel is good. Push now.", "Fuel is fine, time to push."],
    "drs-open": ["DRS is open.", "DRS open."],
    "drs-closed": ["DRS is closed.", "DRS closed."],
  },
  positionChange: {
    unknown: ["Position changed.", "Position change."],
    current: (position) => [`${position}.`, `You're ${position} now.`, `Now ${position}.`],
    gainedOne: (position) => [`Nice pass, ${position}. Now try to gap him.`, `Good pass, up to ${position}. Now build a gap.`, `Great move, ${position}. Now pull a gap on him.`, `Nice pass, ${position}. Keep pushing.`, `Good move, up to ${position}. Keep pushing.`],
    gainedMany: (position, count) => [`Gained ${count} places, ${position}. Great work, now build a gap.`, `Up ${count}, ${position}. Nice driving, now pull away.`, `${position}, up ${count}. Brilliant, now try to gap them.`],
    lost: (position, places, count) => [`Lost ${places === 1 ? "a place" : `${count} places`}, ${position}.`, `Down to ${position}.`, `${position}, down ${count}.`],
  },
  finalLap: (counted) => present("Final lap.", "Last lap, bring it home.", counted ? `Final lap, lap ${counted.lap} of ${counted.total}.` : "This is the last lap."),
  raceTime: (minutes) => {
    const word = capitalize(integerWords(minutes));
    const unit = minutes === 1 ? "minute" : "minutes";
    return [`${word} ${unit} remaining.`, `${word} ${unit} to go.`, `${word} ${unit} left.`];
  },
  fuel: {
    low: { generic: ["Fuel is low.", "Fuel is getting low.", "Fuel is low, watch it."], withLaps: (laps) => [`Fuel is low, ${laps} left.`, `Fuel is getting low, ${laps} left.`] },
    critical: { generic: ["Fuel is critical.", "Fuel critical.", "Fuel is critical."], withLaps: (laps) => [`Fuel is critical, ${laps} left.`, `Fuel critical, ${laps} left.`] },
    save: ["Save fuel or we won't finish the race.", "You need to save fuel to make the finish.", "We're a little short on fuel. Lift and coast."],
    box: (shortfall) => shortfall
      ? [`We're ${shortfall} short on fuel. Box this lap.`, `Fuel won't last, we're ${shortfall} short. Box to refuel.`]
      : ["Fuel won't last to the finish. Box this lap.", "We don't have the fuel to finish. Box to refuel."],
    toFinish: (spare) => present(spare ? `You have enough fuel to finish, ${spare} spare.` : undefined, "You now have enough fuel to finish at this consumption.", "Fuel is good to the finish."),
  },
  tires: {
    wheels: { frontLeft: "front left", frontRight: "front right", rearLeft: "rear left", rearRight: "rear right" },
    cliff: {
      one: (wheel) => [`The ${wheel} tire is at the cliff. Box this lap.`, `The ${wheel} tire is worn out. Box for tires.`],
      many: ["Your tires are at the cliff. Box this lap.", "The tires are worn out. Box for tires."],
    },
    dead: {
      one: (wheel) => [`The ${wheel} tire is dead. Box now.`, `The ${wheel} tire is finished. Box, box.`],
      many: ["The tires are dead. Box now.", "Your tires are finished. Box, box."],
    },
  },
  plan: {
    leads: {
      "replacement-plan-created": ["New plan created.", "We've built a new plan.", "New strategy ready."],
      "plan-switched": ["New plan set.", "Switching to the new plan.", "New plan is active."],
      "auto-plan-ready": ["We have a strategy now.", "Strategy is ready.", "We've worked out a strategy."],
    },
    summary: (stops, nextStopLap) => {
      if (stops === 0) return "No more stops, run to the finish.";
      const count = stops === 1 ? "One stop" : `${capitalize(integerWords(stops))} stops`;
      return `${count}${nextStopLap !== undefined ? `, box on lap ${integerWords(nextStopLap)}` : ""}.`;
    },
  },
  raceFinished: {
    generic: ["Checkered flag, that's the race.", "That's the flag, race over.", "Race over, bring it home.", "Checkered flag, good effort out there."],
    withPosition: (position) => [`Checkered flag. You finish ${position}.`, `That's the flag, ${position}.`, `Race over, you're ${position}. Good effort.`, `${position} at the line. We'll go again next time.`, `Checkered flag, ${position}. Bring it home.`],
  },
  gapRate: {
    gaining: (rate, gap) => gap ? `Gaining ${rate} on the car ahead, ${gap} gap.` : `Gaining ${rate} on the car ahead.`,
    losing: (rate, gap) => gap ? `Losing ${rate} to the car ahead, ${gap} gap.` : `Losing ${rate} to the car ahead.`,
  },
  gapRepeat: (gap) => `Now ${gap} gap.`,
  gapNamed: {
    closingAhead: "You're closing on {name}, {gap} gap.",
    growingAhead: "{name} ahead is pulling away, {gap} gap.",
    closingBehind: "{name} behind is closing, {gap} gap.",
    growingBehind: "You're pulling away, {gap} to {name}.",
    gaining: "Gaining {rate} on {name}, {gap} gap.",
    losing: "Losing {rate} to {name}, {gap} gap.",
    nowAhead: "{name} ahead, {gap}.",
    nowBehind: "{name} behind, {gap}.",
    carNumbered: "car {number}",
  },
  gaps: {
    "gap-ahead-closing": gapLine("You're closing on the car ahead, {gap} gap.", "You're closing the gap to the car ahead.", "Closing on the car ahead."),
    "gap-ahead-growing": gapLine("The car ahead is pulling away, {gap} gap.", "The car ahead is pulling away.", "Car ahead is getting away."),
    "gap-behind-closing": gapLine("The car behind is closing, {gap} gap.", "The car behind is closing in.", "Car behind is closing."),
    "gap-behind-growing": gapLine("You're pulling away, {gap} to the car behind.", "You're pulling away from the car behind.", "Car behind is dropping back."),
    "gap-behind-still-closing": gapLine("He's still gaining on you, {gap} gap.", "He's still gaining on you.", "He's still closing on you."),
    "gap-behind-still-closing-explicit": gapLine("The car behind is still closing, {gap} gap.", "The car behind is still closing.", "The car behind is still closing."),
    "gap-ahead-still-closing": gapLine("Still reeling him in, {gap} gap.", "Still reeling him in.", "Still closing him down."),
    "gap-ahead-still-closing-explicit": gapLine("Still closing on the car ahead, {gap} gap.", "Still closing on the car ahead.", "Still closing on the car ahead."),
    "gap-behind-still-growing": gapLine("Still pulling away from him, {gap} gap.", "Still pulling away from him.", "Still dropping him."),
    "gap-behind-still-growing-explicit": gapLine("Still pulling away from the car behind, {gap} gap.", "Still pulling away from the car behind.", "Still pulling away from the car behind."),
    "gap-ahead-still-growing": gapLine("He's still getting away, {gap} gap.", "He's still getting away.", "He's still pulling clear."),
    "gap-ahead-still-growing-explicit": gapLine("The car ahead is still getting away, {gap} gap.", "The car ahead is still getting away.", "The car ahead is still getting away."),
    "gap-ahead-reversed-growing": gapLine("You're losing him now, {gap} gap.", "You're losing him now.", "He's getting away from you now."),
    "gap-ahead-reversed-growing-explicit": gapLine("The car ahead is pulling away again, {gap} gap.", "The car ahead is pulling away again.", "The car ahead is pulling away again."),
    "gap-ahead-reversed-closing": gapLine("You're catching him again, {gap} gap.", "You're catching him again.", "You're reeling him back in."),
    "gap-ahead-reversed-closing-explicit": gapLine("You're catching the car ahead again, {gap} gap.", "You're catching the car ahead again.", "You're catching the car ahead again."),
    "gap-behind-reversed-growing": gapLine("You're pulling away from him now, {gap} gap.", "You're pulling away from him now.", "You're dropping him now."),
    "gap-behind-reversed-growing-explicit": gapLine("You're pulling away from the car behind now, {gap} gap.", "You're pulling away from the car behind now.", "You're pulling away from the car behind now."),
    "gap-behind-reversed-closing": gapLine("He's coming back at you, {gap} gap.", "He's coming back at you.", "He's closing on you again."),
    "gap-behind-reversed-closing-explicit": gapLine("The car behind is coming back at you, {gap} gap.", "The car behind is coming back at you.", "The car behind is coming back at you."),
  },
  nextCarGap: (gap) => `Gap to next car is ${gap}.`,
  battleAhead: (threeCars, gap) => {
    const lead = threeCars ? "Three cars ahead are fighting" : "The two cars ahead are racing each other";
    return present(gap ? `${lead}, ${gap} up the road. Go and catch them.` : undefined, `${lead}. Go and catch them.`);
  },
  lapPaceNeighbour: (side, faster, delta, estimated) =>
    [`The car ${side === "ahead" ? "ahead" : "behind"} ${estimated ? "looked about" : "was"} ${delta} ${faster ? "faster" : "slower"} that lap.`],
  paceUpdate: (faster, delta) => faster
    ? [`You're ${delta} quicker than last lap.`, `That's ${delta} faster than last lap.`, `You're ${delta} up on last lap.`]
    : [`You're ${delta} slower than last lap.`, `That's ${delta} off last lap pace.`, `You're ${delta} down on last lap.`],
  multiclassBehind: ["Multiclass traffic behind.", "Traffic behind, different class.", "Heads up, multiclass traffic behind."],
  multiclassFasterBehind: ["Faster class behind.", "Faster car coming up behind, different class.", "Heads up, faster class closing from behind."],
  incidentLimit: (remaining, one) => {
    const points = one ? "point" : "points";
    return [`${capitalize(remaining)} incident ${points} left before the limit.`, `Careful, ${remaining} incident ${points} left.`];
  },
  standingsPenalty: {
    player: { time: (amount) => [`You got a time penalty: ${amount}. Try to keep it clean.`], driveThrough: ["You have a drive-through penalty. Try to keep it clean."], generic: ["You have a penalty. Try to keep it clean."] },
    ahead: { time: (amount) => [`Time penalty for the car ahead: ${amount}.`], driveThrough: ["The car ahead has a drive-through penalty."], generic: ["The car ahead has a penalty."] },
    behind: { time: (amount) => [`Time penalty for the car behind: ${amount}.`], driveThrough: ["The car behind has a drive-through penalty."], generic: ["The car behind has a penalty."] },
  },
  paceLineup: {
    single: (row) => [`Line up in row ${row}.`],
    left: (row) => [`Line up in row ${row}, left lane.`, `Row ${row}, on the left.`],
    right: (row) => [`Line up in row ${row}, right lane.`, `Row ${row}, on the right.`],
  },
  gapRisk: {
    medium: "Orange risk.",
    high: "Red risk.",
  },
  riskyDriver: {
    named: (name, ahead, level) => [`${level === "high" ? "Red risk" : "Orange risk"}, ${name} ${ahead ? "ahead" : "behind"}.`],
    numbered: (number, ahead, level) => [`${level === "high" ? "Red risk" : "Orange risk"}, car ${number} ${ahead ? "ahead" : "behind"}.`],
    unnamed: {
      medium: { ahead: "Orange risk ahead.", behind: "Orange risk behind." },
      high: { ahead: "Red risk ahead.", behind: "Red risk behind." },
    },
  },
  hazards: {
    caution: { ahead: "Caution ahead", left: "Caution left side", centre: "Caution in the middle", right: "Caution right side" },
    metres: { 50: "fifty metres", 100: "one hundred metres", 200: "two hundred metres", 300: "three hundred metres", 400: "four hundred metres", 500: "five hundred metres" },
    blocked: "Track blocked ahead. Slow down.",
    gap: { left: "Stopped car ahead. Gap on the left.", centre: "Stopped car ahead. Gap in the middle.", right: "Stopped car ahead. Gap on the right." },
    manyGap: { left: "Cars stopped ahead. Gap on the left.", centre: "Cars stopped ahead. Gap in the middle.", right: "Cars stopped ahead. Gap on the right." },
  },
  incident: {
    crash: "Incident ahead.",
    pileup: "Multi-car incident ahead.",
    trackBlocked: "Track blocked.",
    offTrack: "Cars off track.",
    gap: { left: "Gap on the left.", centre: "Gap in the middle.", right: "Gap on the right." },
  },
  flags: {
    black: ["Black flag. Black flag."],
    blue: ["Blue flag."],
    green: ["Green flag.", "We're green."],
    yellow: ["Yellow flag."],
    red: ["Red flag."],
    white: ["White flag."],
    checkered: ["Checkered flag."],
    penalty: ["Penalty flag shown.", "Penalty flag."],
    black_white: ["Black and white flag. That's a warning, keep it clean.", "Black and white flag, you've been warned. Watch the track limits.", "Warning flag, black and white. Clean it up."],
    red_yellow_stripes: ["Slippery track ahead, red and yellow flag.", "Red and yellow flag, surface is slippery.", "Watch it, slippery surface ahead."],
    mechanical: ["Mechanical flag. Box this lap for repairs."],
    slow_down: ["Slow down penalty. Give the time back.", "Slow down, you have a penalty to serve."],
    debris: ["Debris on track.", "Debris flag, watch the track."],
    none: ["Clear flag."],
  },
  flagSectorLine: (line, sectors) => sectors.length === 1
    ? `${line} in sector ${sectors[0]}.`
    : `${line} in sectors ${joinWords(sectors, "and")}.`,
  flagSectorClearLine: (cleared, remaining) => sectorClearLine({
    one: "Sector {cleared} clear.",
    many: "Sectors {cleared} clear.",
    oneOne: "Sector {cleared} clear, sector {remaining} still yellow.",
    oneMany: "Sector {cleared} clear, sectors {remaining} still yellow.",
    manyOne: "Sectors {cleared} clear, sector {remaining} still yellow.",
    manyMany: "Sectors {cleared} clear, sectors {remaining} still yellow.",
  }, cleared, remaining, "and"),
  flagFollowUp: (line) => `Now ${uncapitalize(line)}`,
  damage: {
    bodyworkParts: { "front-bodywork": "front", "rear-bodywork": "rear", "left-bodywork": "left side", "right-bodywork": "right side", bodywork: "bodywork" },
    grouped: {
      1: (parts) => `Light damage: ${joinWords(parts, "and")}. Keep going.`,
      2: (parts) => `Heavy damage: ${joinWords(parts, "and")}.`,
      3: (parts) => `Critical damage: ${joinWords(parts, "and")}. Box for repairs.`,
    },
    allOver: { 1: "Light damage all over the car. Keep going.", 2: "Heavy damage all over the car.", 3: "Critical damage all over the car." },
    groupedCritical: (parts) => `Critical damage: ${joinWords(parts, "and")}.`,
    critical: fillPart(["The {part} is badly damaged.", "The {part} is in a bad way, take it easy.", "Big damage to the {part}. Bring the car home."]),
    heavyStop: fillPart(["The {part} is badly damaged. Box for repairs.", "The {part} is in a bad way. We need to box.", "The {part} won't last like that. Box for repairs."]),
    parts: damageParts,
    stage: {
      1: fillPart([
        "The {part} has taken a small hit, we should be fine to continue.",
        "Bit of damage to the {part}, nothing serious.",
        "Light damage to the {part}. Should be fine to keep going.",
        "Small knock to the {part}. Nothing to worry about.",
        "The {part} picked up a little damage, carry on.",
        "Minor damage to the {part}, we're okay.",
        "The {part} took a light hit. Keep pushing.",
        "A touch of damage on the {part}, it's fine.",
        "We've got a scrape on the {part}, nothing major.",
        "The {part} has a bit of damage, keep going.",
      ]),
      2: fillPart([
        "The {part} is looking quite bad.",
        "The {part} has taken a big hit.",
        "That's heavy damage to the {part}.",
        "The {part} is in rough shape now.",
        "Big hit on the {part}, you'll feel that.",
        "The {part} is damaged quite badly, manage it.",
        "Heavy damage on the {part}, take it easy.",
        "The {part} doesn't look good, we're losing performance.",
        "That's a lot of damage to the {part}.",
        "The {part} is hurting, look after it.",
      ]),
      3: fillPart([
        "The {part} is badly damaged. Box for repairs.",
        "The {part} is in a bad way. We need to box.",
        "Big damage to the {part}. Box this lap if you can.",
        "The {part} is wrecked. Box, box.",
        "Serious damage to the {part}. Box, we have to repair it.",
        "The {part} is gone. Box for repairs, bring it in.",
        "Critical damage on the {part}. Box when safe.",
        "The {part} is destroyed. Box this lap.",
        "Severe damage to the {part}. Box now, we need to fix it.",
        "The {part} won't last like that. Box for repairs.",
      ]),
    },
    lines: damageLines,
  },
  experiment: {
    version: (label) => {
      const number = /^v(\d+)$/i.exec(label)?.[1];
      return number === undefined ? `${label}.` : `Version ${number}.`;
    },
    cleanLaps: (count) => `${capitalize(word(count))} clean laps.`,
    rejected: {
      "track-limits": "That one doesn't count. Track limits.",
      "car-reset": "That one doesn't count. The car was reset.",
      "incomplete": "That one doesn't count. The lap wasn't complete.",
      "game-invalid": "That one doesn't count. The game marked it invalid.",
      "pit-lap": "That one doesn't count. Pit lap.",
      "session-type": "That one doesn't count. Wrong session type.",
      "unknown": "That lap doesn't count.",
    },
    targetReached: (count) => `That's ${word(count)}. Box when you're ready.`,
    setupFound: "Setup found.",
    lapCounted: (count, target) => `Lap counted. ${capitalize(word(count))} of ${word(target)}.`,
  },
};
