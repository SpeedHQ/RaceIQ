import { capitalize, fillPart, gapLine, joinWords, present, sectorClearLine, spokenLapTime, uncapitalize } from "./shared";
import type { CalloutLocale } from "./types";

const ONES = ["nul", "één", "twee", "drie", "vier", "vijf", "zes", "zeven", "acht", "negen", "tien", "elf", "twaalf", "dertien", "veertien", "vijftien", "zestien", "zeventien", "achttien", "negentien"] as const;
const TENS = ["", "", "twintig", "dertig", "veertig", "vijftig", "zestig", "zeventig", "tachtig", "negentig"] as const;
const DIGITS = ONES.slice(0, 10);

function words(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 999) return "";
  if (value < 20) return ONES[value]!;
  if (value < 100) {
    const unit = value % 10;
    const tens = TENS[Math.floor(value / 10)]!;
    if (unit === 0) return tens;
    return `${unit === 1 ? "een" : ONES[unit]}${unit === 2 || unit === 3 ? "ën" : "en"}${tens}`;
  }
  const hundreds = Math.floor(value / 100);
  const remainder = value % 100;
  const base = hundreds === 1 ? "honderd" : `${ONES[hundreds]}honderd`;
  return remainder ? `${base} ${remainder === 1 ? "een" : words(remainder)}` : base;
}
const minutes = (count: number): string => count === 1 ? "één minuut" : `${words(count)} minuten`;
const seconds = (count: number): string => count === 1 ? "één seconde" : `${words(count)} seconden`;
const lapWords = { words, minutes, digits: DIGITS, point: "komma", flat: "precies" };
const pace = (scope: "class" | "overall"): string => scope === "class" ? "klassetempo" : "algemene tempo";

const COUNT_WORDS = ["nul", "één", "twee", "drie", "vier", "vijf", "zes", "zeven", "acht", "negen", "tien", "elf", "twaalf", "dertien", "veertien", "vijftien", "zestien", "zeventien", "achttien", "negentien", "twintig"];
const word = (count: number): string => COUNT_WORDS[count] ?? String(count);

export const nl: CalloutLocale = {
  integerWords: words,
  digitWords: DIGITS,
  scopeTitle: { class: "Klasse", overall: "Algemeen" },
  delta: {
    underTenth: "minder dan een tiende",
    oneTenth: "een tiende",
    half: "een halve seconde",
    tenths: (count) => `${ONES[count]} tienden`,
    oneSecond: "één seconde",
    seconds: (whole, fraction) => fraction ? `${words(whole)} komma ${DIGITS[fraction]} seconden` : `${words(whole)} seconden`,
    fallback: (seconds) => `${seconds} seconden`,
  },
  laps: { lessThanOne: "minder dan een ronde", about: (count) => count === 1 ? "ongeveer één ronde" : `ongeveer ${words(count)} ronden` },
  gapTime: (m, s) => s === 0 ? minutes(m) : `${minutes(m)} ${seconds(s)}`,
  lapTime: {
    spoken: (m, s, t) => spokenLapTime(lapWords, m, s, t),
    variants: (spoken) => [`Rondetijd, ${spoken}.`, `Je ronde was ${spoken}.`, `Die was ${spoken}.`],
  },
  pace: {
    fastest: {
      class: ["Snelste van de klasse.", "Je bent de snelste van de klasse.", "Klassebeste."],
      overall: ["Algemeen de snelste.", "Je bent algemeen de snelste.", "Snelste van iedereen."],
    },
    setting: ["Jij bepaalt het racetempo.", "Jij bepaalt het tempo.", "Het racetempo is van jou."],
    within: (delta, scope) => [`Je zit ${delta} van het ${pace(scope)}.`, `${capitalize(delta)} van het ${pace(scope)}.`, `Je ligt ${delta} achter op het ${pace(scope)}.`],
    off: (delta, scope) => [`Je ronde was ${delta} langzamer dan het ${pace(scope)}.`, `${capitalize(delta)} langzamer dan het ${pace(scope)} in die ronde.`, `Die ronde was ${delta} langzamer dan het ${pace(scope)}.`],
    outlier: (delta, scope) => [`Die ronde was ${delta} langzamer dan het ${pace(scope)}.`, `Je ronde was ${delta} langzamer dan het ${pace(scope)}.`, `${capitalize(delta)} langzamer dan het ${pace(scope)} in die ronde.`],
  },
  opponentLap: {
    same: ["Zelfde tempo als de tegenstander vorige ronde.", "Je hield de tegenstander bij vorige ronde."],
    opponentFaster: (spoken) => [`De tegenstander was ${spoken} sneller vorige ronde.`, `De tegenstander was vorige ronde ${spoken} sneller.`, `Hij was vorige ronde ${spoken} sneller.`],
    youFaster: (spoken) => [`Je was ${spoken} sneller vorige ronde.`, `Je was vorige ronde ${spoken} sneller.`, `Je pakte hem vorige ronde ${spoken} af.`],
  },
  radioCheck: "Radiocheck.",
  greeting: ["Hé, dit is je engineer. Ik ben via de radio bij je. Laten we gaan racen.", "Radio staat aan, ik heb je. Laten we er een goede van maken."],
  engineerQuestion: {
    checking: ["Ik kijk even.", "Even checken.", "Momentje, ik check het nu."],
    failures: {
      "no-live-session": "Ik heb nu geen livedata.",
      "missing-provider": "Ik heb eerst een AI-model nodig. Kies er een in de instellingen.",
      "provider-failed": "Sorry, ik kreeg geen antwoord. Vraag het me nog eens.",
      timeout: "Dat duurde te lang. Vraag het me nog eens.",
      cancelled: "Oké, laat maar.",
      "session-changed": "De sessie is veranderd. Vraag het me nog eens.",
    },
  },
  previewLines: {
    "tires-cold": "De banden zijn koud.",
    "tires-optimal": "De banden zijn optimaal.",
    "pit-this-lap": "Pit deze ronde.",
    "pit-pit-pit": "Pit, pit, pit.",
  },
  spotter: {
    clear: "Vrij.",
    "car-left": "Auto links.",
    "car-right": "Auto rechts.",
    "still-there": "Nog steeds daar.",
    "three-wide-left": "Drie naast elkaar, links.",
    "three-wide-right": "Drie naast elkaar, rechts.",
    "clear-left": "Links vrij.",
    "clear-right": "Rechts vrij.",
  },
  compose: { joiners: [" ", ", en ", "; "], lowercaseStart: /^\p{Lu}\p{Ll}+/u },
  position: (value) => `P ${words(value)}`,
  encouragement: {
    personalBest: ["Persoonlijk record!", "Nieuwe beste ronde, goed gereden!", "Briljant, de snelste tot nu toe!"],
    fasterPrefix: ["Mooi, dat was sneller.", "Goed, snellere ronde.", "Blijf pushen, dat was sneller."],
    fasterSuffix: ["Dat was sneller.", "Goed werk, blijf pushen.", "Beter, ga zo door."],
  },
  fixed: {
    "pre-lights": ["Maak je klaar voor de start.", "Startprocedure, blijf gefocust.", "Bijna zover. Maak je klaar."],
    "green-flag": ["Groene vlag.", "We zijn groen.", "Groen, groen, groen."],
    "lap-completed": ["Ronde voltooid.", "Ronde klaar.", "Dat was de ronde."],
    "lap-invalidated": ["Ronde ongeldig.", "Die ronde telt niet mee.", "Ronde geschrapt."],
    "track-cut": ["Track limits. Hou het netjes.", "Daar sneed je af. Hou je rondes schoon.", "Dat was naast de baan. Blijf binnen de lijnen."],
    "opponent-lap-completed": ["Een tegenstander heeft een ronde voltooid.", "Een tegenstander is net over de streep."],
    "multiclass-traffic": ["Multiclass-verkeer voor je.", "Verkeer voor je, andere klasse.", "Let op, multiclass-verkeer voor je."],
    "heavy-traffic-ahead": ["Zwaar verkeer verderop.", "Verkeer bouwt zich verderop op.", "Let op, zwaar verkeer verderop."],
    "penalty-issued": ["Straf opgelegd.", "Je hebt een straf gekregen.", "We hebben een straf."],
    "strategy-pending": ["We houden de auto in de gaten en bedenken een strategie.", "Rij gewoon hard, ik laat het weten zodra we een strategie hebben.", "Focus op het rijden, ik laat het weten als de strategie verandert."],
    "flag-change": ["Vlag veranderd.", "Vlagwissel."],
    "pit-this-lap": ["Pit deze ronde.", "Kom deze ronde binnen."],
    "pit-pit-pit": ["Pit, pit, pit."],
    "tyres-cold": ["De banden zijn koud.", "De banden zijn nog koud.", "Banden koud, breng wat warmte erin."],
    "tyres-hot": ["De banden zijn heet.", "De banden worden heet.", "Pas op, de banden zijn heet."],
    "tyres-cooking": ["De banden oververhitten.", "De banden koken.", "Je oververhit de banden."],
    "water-temperature-hot": ["De watertemperatuur is hoog.", "Watertemperatuur hoog.", "Let op de watertemperatuur, die is hoog."],
    "water-temperature-clear": ["De watertemperatuur is goed.", "De watertemperatuur is weer normaal."],
    "rain-changed": ["De regenomstandigheden zijn veranderd.", "De regen verandert.", "De regen is veranderd."],
    "session-ended": ["Sessie afgelopen.", "Dat was de sessie.", "De sessie is voorbij."],
    "race-finished-p1": [
      "Ja! P één, je hebt gewonnen!",
      "Dat is de zege! P één, briljant gereden!",
      "Yes! P één! Wat een race!",
      "Winnaar! P één, absoluut geweldig.",
      "Je hebt het gedaan, P één! Neem een buiging.",
      "Geblokte vlag en de zege is van jou. P één!",
      "Racezege! Fantastisch gedaan.",
      "P één, P één! Perfect gereden.",
    ],
    "race-finished-p2": [
      "P twee, goed gereden. Tweede plaats.",
      "Geblokte vlag, P twee. Sterk resultaat.",
      "P twee over de streep. Goed gedaan.",
      "Tweede plaats, P twee. Mooie punten vandaag.",
      "P twee, zo dichtbij. Goede inzet.",
      "Dat is P twee. Goede race, goed gereden.",
      "P twee, op het podium. Mooi werk.",
    ],
    "race-finished-p3": [
      "P drie, dat is een podium! Goed gedaan.",
      "Podium! P drie bij de vlag.",
      "P drie, op het podium. Mooi werk.",
      "Derde plaats, P drie. Goed gevochten.",
      "P drie, dat podium nemen we.",
      "Dat is P drie, een podiumplek. Geweldig gedaan.",
      "P drie over de streep. Champagne voor jou.",
    ],
    "driver-changed": ["Een tegenstander heeft van coureur gewisseld.", "Coureurwissel bij een tegenstander."],
    "push-now": ["Laatste ronden. Brandstof ziet er goed uit. Nu pushen.", "Brandstof is goed. Nu pushen.", "Brandstof is prima, tijd om te pushen."],
    "drs-open": ["DRS is open.", "DRS open."],
    "drs-closed": ["DRS is dicht.", "DRS dicht."],
  },
  positionChange: {
    unknown: ["Positie veranderd.", "Positiewissel."],
    current: (position) => [`${position}.`, `Je bent nu ${position}.`, `Nu ${position}.`],
    gainedOne: (position) => [`Mooie inhaalactie, ${position}. Probeer nu een gat te slaan.`, `Goede inhaalactie, omhoog naar ${position}. Bouw nu een gat op.`, `Prima actie, ${position}. Trek nu een gat naar hem.`, `Mooie inhaalactie, ${position}. Blijf pushen.`, `Goede actie, omhoog naar ${position}. Blijf pushen.`],
    gainedMany: (position, count) => [`${capitalize(count)} plaatsen gewonnen, ${position}. Goed werk, bouw nu een gat op.`, `${capitalize(count)} plaatsen omhoog, ${position}. Mooi gereden, rij nu weg.`, `${position}, ${count} plaatsen omhoog. Briljant, probeer nu een gat te slaan.`],
    lost: (position, places, count) => [places === 1 ? `Een plaats verloren, ${position}.` : `${capitalize(count)} plaatsen verloren, ${position}.`, `Terug naar ${position}.`, places === 1 ? `${position}, een plaats terug.` : `${position}, ${count} plaatsen terug.`],
  },
  finalLap: (counted) => present("Laatste ronde.", "Laatste ronde, breng hem thuis.", counted ? `Laatste ronde, ronde ${counted.lap} van ${counted.total}.` : "Dit is de laatste ronde."),
  raceTime: (count) => {
    const phrase = minutes(count);
    return [`Nog ${phrase}.`, `${capitalize(phrase)} te gaan.`, `${capitalize(phrase)} resterend.`];
  },
  fuel: {
    low: { generic: ["De brandstof is laag.", "De brandstof raakt op.", "Brandstof laag, hou het in de gaten."], withLaps: (laps) => [`Brandstof laag, nog ${laps}.`, `De brandstof raakt op, nog ${laps}.`] },
    critical: { generic: ["De brandstof is kritiek.", "Brandstof kritiek.", "De brandstof is kritiek."], withLaps: (laps) => [`Brandstof kritiek, nog ${laps}.`, `De brandstof is kritiek, nog ${laps}.`] },
    save: ["Spaar brandstof, anders halen we de finish niet.", "Je moet brandstof sparen om de finish te halen.", "We zitten iets krap in de brandstof. Liften en laten rollen."],
    box: (shortfall) => shortfall
      ? [`We komen ${shortfall} aan brandstof tekort. Box deze ronde.`, `De brandstof haalt het niet, we komen ${shortfall} tekort. Box om te tanken.`]
      : ["De brandstof haalt de finish niet. Box deze ronde.", "We hebben niet genoeg brandstof om te finishen. Box om te tanken."],
    toFinish: (spare) => present(spare ? `Je hebt genoeg brandstof om te finishen, ${spare} over.` : undefined, "Je hebt nu genoeg brandstof om te finishen bij dit verbruik.", "Brandstof is goed tot de finish."),
  },
  tires: {
    wheels: { frontLeft: "linksvoor", frontRight: "rechtsvoor", rearLeft: "linksachter", rearRight: "rechtsachter" },
    cliff: {
      one: (wheel) => [`De band ${wheel} stort nu in. Box deze ronde.`, `De band ${wheel} is versleten. Box voor banden.`],
      many: ["Je banden storten nu in. Box deze ronde.", "De banden zijn versleten. Box voor banden."],
    },
    dead: {
      one: (wheel) => [`De band ${wheel} is dood. Box nu.`, `De band ${wheel} is op. Box, box.`],
      many: ["De banden zijn dood. Box nu.", "Je banden zijn op. Box, box."],
    },
  },
  plan: {
    leads: {
      "replacement-plan-created": ["Nieuw plan gemaakt.", "We hebben een nieuw plan opgesteld.", "Nieuwe strategie klaar."],
      "plan-switched": ["Nieuw plan ingesteld.", "We schakelen over op het nieuwe plan.", "Het nieuwe plan is actief."],
      "auto-plan-ready": ["We hebben nu een strategie.", "De strategie is klaar.", "We hebben een strategie uitgewerkt."],
    },
    summary: (stops, nextStopLap) => {
      if (stops === 0) return "Geen stops meer, rij door naar de finish.";
      const count = stops === 1 ? "Eén stop" : `${capitalize(words(stops))} stops`;
      return `${count}${nextStopLap !== undefined ? `, pit in ronde ${words(nextStopLap)}` : ""}.`;
    },
  },
  raceFinished: {
    generic: ["Geblokte vlag, dat was de race.", "Dat is de vlag, race voorbij.", "Race voorbij, breng hem thuis.", "Geblokte vlag, goed gedaan daar."],
    withPosition: (position) => [`Geblokte vlag. Je finisht als ${position}.`, `Dat is de vlag, ${position}.`, `Race voorbij, je bent ${position}. Goed gedaan.`, `${position} over de streep. Volgende keer weer.`, `Geblokte vlag, ${position}. Breng hem thuis.`],
  },
  gapRate: {
    gaining: (rate, gap) => gap ? `Je pakt ${rate} op je voorganger, gat ${gap}.` : `Je pakt ${rate} op je voorganger.`,
    losing: (rate, gap) => gap ? `Je verliest ${rate} op je voorganger, gat ${gap}.` : `Je verliest ${rate} op je voorganger.`,
  },
  gapRepeat: (gap) => `Nu ${gap} gat.`,
  gapNamed: {
    closingAhead: "Je komt dichter bij {name}, gat van {gap}.",
    growingAhead: "{name} voor je loopt weg, gat van {gap}.",
    closingBehind: "{name} achter je komt dichterbij, gat van {gap}.",
    growingBehind: "Je loopt weg, {gap} op {name}.",
    gaining: "Je pakt {rate} op {name}, gat van {gap}.",
    losing: "Je verliest {rate} op {name}, gat van {gap}.",
    nowAhead: "{name} voor je, {gap}.",
    nowBehind: "{name} achter je, {gap}.",
    carNumbered: "auto {number}",
  },
  gaps: {
    "gap-ahead-closing": gapLine("Je komt dichter bij de auto voor je, op {gap}.", "Je verkleint het gat naar de auto voor je.", "Je komt dichter bij de auto voor je."),
    "gap-ahead-growing": gapLine("De auto voor je rijdt weg, op {gap}.", "De auto voor je rijdt weg.", "De auto voor je loopt uit."),
    "gap-behind-closing": gapLine("De auto achter je komt dichterbij, op {gap}.", "De auto achter je komt dichterbij.", "Auto achter je komt naderbij."),
    "gap-behind-growing": gapLine("Je loopt uit, {gap} op de auto achter je.", "Je loopt uit op de auto achter je.", "De auto achter je zakt terug."),
    "gap-behind-still-closing": gapLine("Hij komt nog steeds dichterbij, op {gap}.", "Hij komt nog steeds dichterbij.", "Hij loopt nog steeds in."),
    "gap-behind-still-closing-explicit": gapLine("De auto achter je komt nog steeds dichterbij, op {gap}.", "De auto achter je komt nog steeds dichterbij.", "De auto achter je komt nog steeds dichterbij."),
    "gap-ahead-still-closing": gapLine("Je loopt nog steeds in op hem, op {gap}.", "Je loopt nog steeds in op hem.", "Je zet hem nog steeds onder druk."),
    "gap-ahead-still-closing-explicit": gapLine("Je loopt nog steeds in op de auto voor je, op {gap}.", "Je loopt nog steeds in op de auto voor je.", "Je loopt nog steeds in op de auto voor je."),
    "gap-behind-still-growing": gapLine("Je loopt nog steeds weg van hem, op {gap}.", "Je loopt nog steeds weg van hem.", "Je laat hem nog steeds achter."),
    "gap-behind-still-growing-explicit": gapLine("Je loopt nog steeds weg van de auto achter je, op {gap}.", "Je loopt nog steeds weg van de auto achter je.", "Je loopt nog steeds weg van de auto achter je."),
    "gap-ahead-still-growing": gapLine("Hij rijdt nog steeds weg, op {gap}.", "Hij rijdt nog steeds weg.", "Hij loopt nog steeds uit."),
    "gap-ahead-still-growing-explicit": gapLine("De auto voor je rijdt nog steeds weg, op {gap}.", "De auto voor je rijdt nog steeds weg.", "De auto voor je rijdt nog steeds weg."),
    "gap-ahead-reversed-growing": gapLine("Nu verlies je hem, op {gap}.", "Nu verlies je hem.", "Hij rijdt nu bij je weg."),
    "gap-ahead-reversed-growing-explicit": gapLine("De auto voor je rijdt weer weg, op {gap}.", "De auto voor je rijdt weer weg.", "De auto voor je rijdt weer weg."),
    "gap-ahead-reversed-closing": gapLine("Je komt weer bij hem in de buurt, op {gap}.", "Je komt weer bij hem in de buurt.", "Je loopt weer in op hem."),
    "gap-ahead-reversed-closing-explicit": gapLine("Je komt weer bij de auto voor je in de buurt, op {gap}.", "Je komt weer bij de auto voor je in de buurt.", "Je komt weer bij de auto voor je in de buurt."),
    "gap-behind-reversed-growing": gapLine("Nu loop je weg van hem, op {gap}.", "Nu loop je weg van hem.", "Nu laat je hem achter."),
    "gap-behind-reversed-growing-explicit": gapLine("Nu loop je weg van de auto achter je, op {gap}.", "Nu loop je weg van de auto achter je.", "Nu loop je weg van de auto achter je."),
    "gap-behind-reversed-closing": gapLine("Hij komt weer op je af, op {gap}.", "Hij komt weer op je af.", "Hij komt weer dichterbij."),
    "gap-behind-reversed-closing-explicit": gapLine("De auto achter je komt weer op je af, op {gap}.", "De auto achter je komt weer op je af.", "De auto achter je komt weer op je af."),
  },
  nextCarGap: (gap) => `Gat naar de volgende auto is ${gap}.`,
  battleAhead: (threeCars, gap) => {
    const lead = threeCars ? "De drie auto's voor je vechten met elkaar" : "De twee auto's voor je strijden met elkaar";
    return present(gap ? `${lead}, op ${gap} van je. Ga ze pakken.` : undefined, `${lead}. Ga ze pakken.`);
  },
  lapPaceNeighbour: (side, faster, delta, estimated) =>
    [`De auto ${side === "ahead" ? "voor" : "achter"} je was die ronde ${estimated ? "ongeveer " : ""}${delta} ${faster ? "sneller" : "langzamer"}.`],
  paceUpdate: (faster, delta) => faster
    ? [`Je bent ${delta} sneller dan de vorige ronde.`, `Dat is ${delta} sneller dan de vorige ronde.`, `Je staat ${delta} voor op de vorige ronde.`]
    : [`Je bent ${delta} langzamer dan de vorige ronde.`, `Dat is ${delta} onder het tempo van de vorige ronde.`, `Je staat ${delta} achter op de vorige ronde.`],
  multiclassBehind: ["Multiclass-verkeer achter je.", "Verkeer achter je, andere klasse.", "Let op, multiclass-verkeer achter je."],
  multiclassFasterBehind: ["Snellere klasse achter je.", "Snellere auto komt van achteren, andere klasse.", "Let op, snellere klasse nadert van achteren."],
  incidentLimit: (remaining, one) => one
    ? ["Één incidentpunt over tot de limiet.", "Voorzichtig, nog één incidentpunt over."]
    : [`${capitalize(remaining)} incidentpunten over tot de limiet.`, `Voorzichtig, nog ${remaining} incidentpunten over.`],
  standingsPenalty: {
    player: { time: (amount) => [`Je hebt een tijdstraf gekregen: ${amount}. Probeer het netjes te houden.`], driveThrough: ["Je hebt een drive-through-straf. Probeer het netjes te houden."], generic: ["Je hebt een straf. Probeer het netjes te houden."] },
    ahead: { time: (amount) => [`Tijdstraf voor de auto voor je: ${amount}.`], driveThrough: ["De auto voor je heeft een drive-through."], generic: ["De auto voor je heeft een straf."] },
    behind: { time: (amount) => [`Tijdstraf voor de auto achter je: ${amount}.`], driveThrough: ["De auto achter je heeft een drive-through."], generic: ["De auto achter je heeft een straf."] },
  },
  paceLineup: {
    single: (row) => [`Sluit aan op rij ${row}.`],
    left: (row) => [`Sluit aan op rij ${row}, linkerbaan.`, `Rij ${row}, links.`],
    right: (row) => [`Sluit aan op rij ${row}, rechterbaan.`, `Rij ${row}, rechts.`],
  },
  gapRisk: {
    medium: "Oranje risico.",
    high: "Rood risico.",
  },
  riskyDriver: {
    named: (name, ahead, level) => level === "high"
      ? [`Rood risico, ${name} ${ahead ? "voor je" : "achter je"}.`]
      : [`Oranje risico, ${name} ${ahead ? "voor je" : "achter je"}.`],
    numbered: (number, ahead, level) => level === "high"
      ? [`Rood risico, auto ${number} ${ahead ? "voor je" : "achter je"}.`]
      : [`Oranje risico, auto ${number} ${ahead ? "voor je" : "achter je"}.`],
    unnamed: {
      medium: { ahead: "Oranje risico voor je.", behind: "Oranje risico achter je." },
      high: { ahead: "Rood risico voor je.", behind: "Rood risico achter je." },
    },
  },
  hazards: {
    caution: { ahead: "Pas op voor je", left: "Pas op links", centre: "Pas op midden", right: "Pas op rechts" },
    metres: { 50: "vijftig meter", 100: "honderd meter", 200: "tweehonderd meter", 300: "driehonderd meter", 400: "vierhonderd meter", 500: "vijfhonderd meter" },
    blocked: "Baan voor je geblokkeerd. Rustig aan.",
    gap: { left: "Stilstaande auto voor je. Ruimte links.", centre: "Stilstaande auto voor je. Ruimte in het midden.", right: "Stilstaande auto voor je. Ruimte rechts." },
    manyGap: { left: "Stilstaande auto's voor je. Ruimte links.", centre: "Stilstaande auto's voor je. Ruimte in het midden.", right: "Stilstaande auto's voor je. Ruimte rechts." },
  },
  incident: {
    crash: "Incident voor je.",
    pileup: "Groot incident voor je.",
    trackBlocked: "Baan geblokkeerd.",
    offTrack: "Auto's naast de baan.",
    gap: { left: "Ruimte links.", centre: "Ruimte in het midden.", right: "Ruimte rechts." },
  },
  flags: {
    black: ["Zwarte vlag. Zwarte vlag."],
    blue: ["Blauwe vlag."],
    green: ["Groene vlag.", "We zijn groen."],
    yellow: ["Gele vlag."],
    red: ["Rode vlag."],
    white: ["Witte vlag."],
    checkered: ["Geblokte vlag."],
    penalty: ["Strafvlag getoond.", "Strafvlag."],
    black_white: ["Zwart-witte vlag. Dat is een waarschuwing, rij schoon.", "Zwart-witte vlag, je bent gewaarschuwd. Let op de baanlimieten.", "Waarschuwingsvlag, zwart en wit. Rij schoner."],
    red_yellow_stripes: ["Gladde baan voor je, rood-gele vlag.", "Rood-gele vlag, het wegdek is glad.", "Pas op, glad wegdek voor je."],
    slow_down: ["Slow-down-straf. Geef de tijd terug.", "Doe rustig aan, je moet een straf inlossen."],
    debris: ["Brokstukken op de baan.", "Brokstukkenvlag, let op de baan."],
    mechanical: ["Mechanische vlag. Kom deze ronde binnen voor reparatie."],
    none: ["Vlaggen weg.", "De baan is vrij van vlaggen.", "Geen vlaggen meer."],
  },
  flagSectorLine: (line, sectors) => sectors.length === 1
    ? `${line} in sector ${sectors[0]}.`
    : `${line} in sectoren ${joinWords(sectors, "en")}.`,
  flagSectorClearLine: (cleared, remaining) => sectorClearLine({
    one: "Sector {cleared} vrij.",
    many: "Sectoren {cleared} vrij.",
    oneOne: "Sector {cleared} vrij, sector {remaining} nog geel.",
    oneMany: "Sector {cleared} vrij, sectoren {remaining} nog geel.",
    manyOne: "Sectoren {cleared} vrij, sector {remaining} nog geel.",
    manyMany: "Sectoren {cleared} vrij, sectoren {remaining} nog geel.",
  }, cleared, remaining, "en"),
  flagFollowUp: (line) => `Nu ${uncapitalize(line)}`,
  damage: {
    bodyworkParts: { "front-bodywork": "de voorkant", "rear-bodywork": "de achterkant", "left-bodywork": "de linkerkant", "right-bodywork": "de rechterkant", bodywork: "het koetswerk" },
    grouped: {
      1: (parts) => `Lichte schade: ${joinWords(parts, "en")}. Rij door.`,
      2: (parts) => `Zware schade: ${joinWords(parts, "en")}.`,
      3: (parts) => `Kritieke schade: ${joinWords(parts, "en")}. Box voor reparatie.`,
    },
    allOver: { 1: "Lichte schade rondom de auto. Rij door.", 2: "Zware schade rondom de auto.", 3: "Kritieke schade aan de hele auto." },
    groupedCritical: (parts) => `Kritieke schade: ${joinWords(parts, "en")}.`,
    critical: fillPart(["Zware schade: {part}.", "Dit ziet er slecht uit: {part}. Doe rustig aan.", "Grote schade: {part}. Breng de auto thuis."]),
    heavyStop: fillPart(["{Part} is zwaar beschadigd. Kom binnen voor reparatie.", "{Part} is in kritieke staat. We moeten binnenkomen.", "{Part} heeft ernstige schade. Kom binnen om te repareren."]),
    parts: {
      "left side of the front wing": "de linkerkant van de voorvleugel",
      "right side of the front wing": "de rechterkant van de voorvleugel",
      "rear wing": "de achtervleugel",
      floor: "de bodemplaat",
      diffuser: "de diffuser",
      sidepod: "de sidepod",
      engine: "de motor",
      gearbox: "de versnellingsbak",
      "front-left tyre": "de band linksvoor",
      "front-left brake": "de rem linksvoor",
      "front-right tyre": "de band rechtsvoor",
      "front-right brake": "de rem rechtsvoor",
      "rear-left tyre": "de band linksachter",
      "rear-left brake": "de rem linksachter",
      "rear-right tyre": "de band rechtsachter",
      "rear-right brake": "de rem rechtsachter",
      "front-left suspension": "de ophanging linksvoor",
      "front-right suspension": "de ophanging rechtsvoor",
      "rear-left suspension": "de ophanging linksachter",
      "rear-right suspension": "de ophanging rechtsachter",
      aero: "de aerodynamica",
    },
    stage: {
      1: fillPart(["{Part} heeft een lichte klap gekregen, we kunnen door.", "{Part} heeft wat schade, niets ernstigs.", "{Part} heeft een lichte tik gehad. Geen zorgen.", "{Part} heeft een beetje schade, ga door."]),
      2: fillPart(["{Part} ziet er slecht uit.", "{Part} heeft een flinke klap gekregen.", "{Part} is er slecht aan toe, ga voorzichtig.", "{Part} ziet er niet goed uit, we verliezen prestaties."]),
      3: fillPart(["{Part} is zwaar beschadigd. Kom binnen voor reparatie.", "{Part} is in kritieke staat. We moeten binnenkomen.", "{Part} houdt het zo niet. Pit, pit.", "{Part} heeft ernstige schade. Kom binnen om te repareren."]),
    },
    lines: {
      "drs-fault": ["We hebben een DRS-storing.", "DRS-storing gemeld."],
      "ers-fault": ["We hebben een ERS-storing.", "ERS-storing gemeld."],
      "engine-blown": ["De motor is opgeblazen.", "Motorschade, hij is geklapt."],
      "engine-seized": ["De motor is vastgelopen.", "Motor vastgelopen, zet de auto veilig aan de kant."],
      "front-bodywork": ["Een paar deuken voorin, we kunnen door.", "Lichte schade voorin, niets ernstigs."],
      "rear-bodywork": ["Een paar deuken achterin, we kunnen door.", "Lichte schade achterin, niets ernstigs."],
      "left-bodywork": ["Een paar deuken links, we kunnen door.", "Lichte schade links, niets ernstigs."],
      "right-bodywork": ["Een paar deuken rechts, we kunnen door.", "Lichte schade rechts, niets ernstigs."],
      bodywork: ["Een paar deuken aan de auto, we kunnen door.", "Lichte schade aan de auto, niets ernstigs."],
      "coolant-warning": ["De koelvloeistoftemperatuur is hoog, hou het in de gaten.", "De koelvloeistof wordt heet."],
      "fuel-pressure-warning": ["We hebben lage brandstofdruk.", "Waarschuwing: brandstofdruk is laag."],
      "oil-pressure-warning": ["We hebben lage oliedruk.", "Waarschuwing: oliedruk is laag."],
      "engine-stalled": ["Je hebt de motor laten afslaan.", "Motor afgeslagen, probeer hem opnieuw te starten."],
      "oil-temperature-warning": ["De olietemperatuur is hoog, hou het in de gaten.", "De olie wordt heet."],
      "required-repairs": ["Je hebt verplichte reparaties uit te voeren.", "Verplichte reparaties staan open."],
      "optional-repairs": ["We hebben schade, maar geen verplichte reparaties.", "De auto is beschadigd, maar reparaties zijn optioneel."],
      "front-left-tyre-flat": ["De band linksvoor is lek. Box deze ronde.", "Lekke band linksvoor. Box deze ronde."],
      "front-left-wheel-detached": ["Het wiel linksvoor is eraf. Box deze ronde.", "Wiel linksvoor kwijt. Box deze ronde."],
      "front-right-tyre-flat": ["De band rechtsvoor is lek. Box deze ronde.", "Lekke band rechtsvoor. Box deze ronde."],
      "front-right-wheel-detached": ["Het wiel rechtsvoor is eraf. Box deze ronde.", "Wiel rechtsvoor kwijt. Box deze ronde."],
      "rear-left-tyre-flat": ["De band linksachter is lek. Box deze ronde.", "Lekke band linksachter. Box deze ronde."],
      "rear-left-wheel-detached": ["Het wiel linksachter is eraf. Box deze ronde.", "Wiel linksachter kwijt. Box deze ronde."],
      "rear-right-tyre-flat": ["De band rechtsachter is lek. Box deze ronde.", "Lekke band rechtsachter. Box deze ronde."],
      "rear-right-wheel-detached": ["Het wiel rechtsachter is eraf. Box deze ronde.", "Wiel rechtsachter kwijt. Box deze ronde."],
    },
  },
  experiment: {
    version: (label) => {
      const number = /^v(\d+)$/i.exec(label)?.[1];
      return number === undefined ? `${label}.` : `Versie ${number}.`;
    },
    cleanLaps: (count) => `${capitalize(word(count))} schone rondes.`,
    rejected: {
      "track-limits": "Die telt niet. Track limits.",
      "car-reset": "Die telt niet. De auto is teruggezet.",
      "incomplete": "Die telt niet. Ronde niet compleet.",
      "game-invalid": "Die telt niet. Het spel keurt hem af.",
      "pit-lap": "Die telt niet. Pitronde.",
      "session-type": "Die telt niet. Verkeerd type sessie.",
      "unknown": "Die ronde telt niet.",
    },
    targetReached: (count) => `Dat zijn er ${word(count)}. Kom binnen wanneer je wilt.`,
    setupFound: "Setup gevonden.",
    lapCounted: (count, target) => `Ronde telt. ${capitalize(word(count))} van ${word(target)}.`,
  },
};
