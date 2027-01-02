import { capitalize, fillPart, gapLine, joinWords, present, sectorClearLine, spokenLapTime } from "./shared";
import type { CalloutLocale } from "./types";

const ONES = ["null", "eins", "zwei", "drei", "vier", "fünf", "sechs", "sieben", "acht", "neun", "zehn", "elf", "zwölf", "dreizehn", "vierzehn", "fünfzehn", "sechzehn", "siebzehn", "achtzehn", "neunzehn"] as const;
const TENS = ["", "", "zwanzig", "dreißig", "vierzig", "fünfzig", "sechzig", "siebzig", "achtzig", "neunzig"] as const;
const DIGITS = ONES.slice(0, 10);

function words(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 999) return "";
  if (value < 20) return ONES[value]!;
  if (value < 100) {
    const unit = value % 10;
    return unit ? `${unit === 1 ? "ein" : ONES[unit]}und${TENS[Math.floor(value / 10)]}` : TENS[value / 10]!;
  }
  const hundreds = Math.floor(value / 100);
  const remainder = value % 100;
  return `${hundreds === 1 ? "ein" : ONES[hundreds]}hundert${remainder ? words(remainder) : ""}`;
}
const minutes = (count: number): string => count === 1 ? "eine Minute" : `${words(count)} Minuten`;
const seconds = (count: number): string => count === 1 ? "eine Sekunde" : `${words(count)} Sekunden`;
const lapWords = { words, minutes, digits: DIGITS, point: "Komma", flat: "genau" };

const COUNT_WORDS = ["null", "eins", "zwei", "drei", "vier", "fünf", "sechs", "sieben", "acht", "neun", "zehn", "elf", "zwölf", "dreizehn", "vierzehn", "fünfzehn", "sechzehn", "siebzehn", "achtzehn", "neunzehn", "zwanzig"];
const word = (count: number): string => COUNT_WORDS[count] ?? String(count);

export const de: CalloutLocale = {
  integerWords: words,
  digitWords: DIGITS,
  scopeTitle: { class: "Klasse", overall: "Gesamt" },
  delta: {
    underTenth: "unter einem Zehntel",
    oneTenth: "ein Zehntel",
    half: "eine halbe Sekunde",
    tenths: (count) => `${ONES[count]} Zehntel`,
    oneSecond: "eine Sekunde",
    seconds: (whole, fraction) => fraction ? `${words(whole)} Komma ${DIGITS[fraction]} Sekunden` : `${words(whole)} Sekunden`,
    fallback: (seconds) => `${seconds} Sekunden`,
  },
  laps: { lessThanOne: "weniger als eine Runde", about: (count) => count === 1 ? "etwa eine Runde" : `etwa ${words(count)} Runden` },
  gapTime: (m, s) => s === 0 ? minutes(m) : `${minutes(m)} ${seconds(s)}`,
  lapTime: {
    spoken: (m, s, t) => spokenLapTime(lapWords, m, s, t),
    variants: (spoken) => [`Rundenzeit, ${spoken}.`, `Deine Runde war ${spoken}.`, `Das war ${spoken}.`],
  },
  pace: {
    fastest: {
      class: ["Schnellste in der Klasse.", "Du bist am schnellsten in der Klasse.", "Du führst das Klassentempo an."],
      overall: ["Insgesamt am schnellsten.", "Du bist insgesamt am schnellsten.", "Du führst das Gesamttempo an."],
    },
    setting: ["Du gibst das Renntempo vor.", "Du bestimmst das Tempo.", "Das Renntempo gehört dir."],
    within: (delta, scope) => {
      const pace = scope === "class" ? "Klassentempo" : "Gesamttempo";
      return [`Du bist ${delta} vom ${pace} entfernt.`, `${capitalize(delta)} Rückstand aufs ${pace}.`, `Du liegst ${delta} hinter dem ${pace}.`];
    },
    off: (delta, scope) => {
      const pace = scope === "class" ? "Klassentempo" : "Gesamttempo";
      return [`Deine Runde war ${delta} langsamer als das ${pace}.`, `${capitalize(delta)} langsamer als das ${pace} in dieser Runde.`, `Die Runde war ${delta} langsamer als das ${pace}.`];
    },
    outlier: (delta, scope) => {
      const pace = scope === "class" ? "Klassentempo" : "Gesamttempo";
      return [`Die Runde war ${delta} langsamer als das ${pace}.`, `Deine Runde war ${delta} langsamer als das ${pace}.`, `${capitalize(delta)} langsamer als das ${pace} in dieser Runde.`];
    },
  },
  opponentLap: {
    same: ["Gleiches Tempo wie der Gegner in der letzten Runde.", "Du warst genauso schnell wie der Gegner."],
    opponentFaster: (spoken) => [`Der Gegner war in der letzten Runde ${spoken} schneller.`, `Der Gegner war letzte Runde ${spoken} flotter.`, `Er war in der letzten Runde ${spoken} schneller.`],
    youFaster: (spoken) => [`Du warst in der letzten Runde ${spoken} schneller.`, `Du warst letzte Runde ${spoken} flotter.`, `Du hast ihm letzte Runde ${spoken} abgenommen.`],
  },
  radioCheck: "Funkcheck.",
  greeting: ["Hey, hier ist dein Ingenieur. Ich bin per Funk für dich da. Los geht's auf die Strecke.", "Funk ist live, ich bin bei dir. Auf ein gutes Rennen."],
  engineerQuestion: {
    checking: ["Ich schaue nach.", "Lass mich kurz nachsehen.", "Moment, ich prüfe das."],
    failures: {
      "no-live-session": "Ich habe gerade keine Live-Daten.",
      "missing-provider": "Ich brauche zuerst ein KI-Modell. Wähl eins in den Einstellungen aus.",
      "provider-failed": "Sorry, ich habe keine Antwort bekommen. Frag mich noch mal.",
      timeout: "Das hat zu lange gedauert. Frag mich noch mal.",
      cancelled: "Okay, vergiss es.",
      "session-changed": "Die Session hat gewechselt. Frag mich noch mal.",
    },
  },
  previewLines: {
    "tires-cold": "Die Reifen sind kalt.",
    "tires-optimal": "Die Reifen sind im optimalen Bereich.",
    "pit-this-lap": "Box diese Runde.",
    "pit-pit-pit": "Box, Box, Box.",
  },
  spotter: {
    clear: "Frei.",
    "car-left": "Auto links.",
    "car-right": "Auto rechts.",
    "still-there": "Noch da.",
    "three-wide-left": "Drei nebeneinander, links.",
    "three-wide-right": "Drei nebeneinander, rechts.",
    "clear-left": "Links frei.",
    "clear-right": "Rechts frei.",
  },
  compose: { joiners: [" "], lowercaseStart: null },
  position: (value) => `P ${words(value)}`,
  encouragement: {
    personalBest: ["Persönliche Bestzeit!", "Neue Bestzeit, super gefahren!", "Brillant, die schnellste bisher!"],
    fasterPrefix: ["Schön, das war schneller.", "Gut, schnellere Runde.", "Weiter pushen, das war schneller."],
    fasterSuffix: ["Das war schneller.", "Gute Arbeit, weiter pushen.", "Besser, mehr davon."],
  },
  fixed: {
    "pre-lights": ["Mach dich bereit für den Start.", "Startprozedur, bleib fokussiert.", "Gleich geht's los. Bereit machen."],
    "green-flag": ["Grüne Flagge.", "Wir sind grün.", "Grün, grün, grün."],
    "lap-completed": ["Runde abgeschlossen.", "Runde geschafft.", "Das war die Runde."],
    "lap-invalidated": ["Runde ungültig.", "Diese Runde zählt nicht.", "Runde gestrichen."],
    "track-cut": ["Track Limits. Bleib sauber.", "Da hast du abgekürzt. Halt die Runden sauber.", "Das war neben der Strecke. Bleib innerhalb der Linien."],
    "opponent-lap-completed": ["Gegner hat eine Runde beendet.", "Gegner ist gerade über die Linie."],
    "multiclass-traffic": ["Mehrklassen-Verkehr voraus.", "Verkehr voraus, andere Klasse.", "Achtung, Mehrklassen-Verkehr voraus."],
    "heavy-traffic-ahead": ["Starker Verkehr voraus.", "Stau bildet sich voraus.", "Achtung, starker Verkehr voraus."],
    "penalty-issued": ["Strafe verhängt.", "Du hast eine Strafe kassiert.", "Wir haben eine Strafe."],
    "strategy-pending": ["Wir beobachten das Auto und entwickeln eine Strategie.", "Fahr einfach schnell, ich sage dir Bescheid, sobald wir eine Strategie haben.", "Konzentrier dich aufs Fahren, ich melde mich, wenn sich die Strategie ändert."],
    "flag-change": ["Flagge gewechselt.", "Flaggenwechsel."],
    "pit-this-lap": ["Box diese Runde.", "Diese Runde reinkommen."],
    "pit-pit-pit": ["Box, Box, Box."],
    "tyres-cold": ["Die Reifen sind kalt.", "Die Reifen sind noch kalt.", "Reifen sind kalt, bring Temperatur rein."],
    "tyres-hot": ["Die Reifen sind heiß.", "Die Reifen laufen heiß.", "Vorsicht, die Reifen sind heiß."],
    "tyres-cooking": ["Die Reifen überhitzen.", "Die Reifen kochen.", "Du überhitzt die Reifen."],
    "water-temperature-hot": ["Wassertemperatur ist hoch.", "Wassertemperatur steigt.", "Achte auf die Wassertemperatur, sie ist hoch."],
    "water-temperature-clear": ["Wassertemperatur ist unauffällig.", "Wassertemperatur ist wieder normal."],
    "rain-changed": ["Regenbedingungen haben sich geändert.", "Der Regen ändert sich.", "Der Regen hat sich verändert."],
    "session-ended": ["Session beendet.", "Das war die Session.", "Die Session ist vorbei."],
    "race-finished-p1": [
      "Los geht's! P eins, du hast gewonnen!",
      "Das ist der Sieg! P eins, brillante Fahrt!",
      "Ja! P eins! Was für ein Rennen!",
      "Sieger! P eins, absolut stark.",
      "Du hast es geschafft, P eins! Verbeug dich.",
      "Zielflagge und der Sieg gehört dir. P eins!",
      "Rennsieg! Fantastische Leistung da draußen.",
      "P eins, P eins! Perfekte Fahrt.",
    ],
    "race-finished-p2": [
      "P zwei, tolle Fahrt. Zweiter Platz.",
      "Zielflagge, P zwei. Starkes Ergebnis.",
      "P zwei im Ziel. Gute Arbeit.",
      "Zweiter Platz, P zwei. Solide Punkte heute.",
      "P zwei, so knapp. Tolle Leistung.",
      "Das ist P zwei. Gutes Rennen, gut gefahren.",
      "P zwei, auf dem Podium. Gut gemacht.",
    ],
    "race-finished-p3": [
      "P drei, das ist ein Podium! Gut gemacht.",
      "Podium! P drei an der Flagge.",
      "P drei, auf dem Podium. Gut gemacht.",
      "Dritter Platz, P drei. Guter Kampf.",
      "P drei, dieses Podium nehmen wir.",
      "Das ist P drei, ein Podiumsplatz. Starke Arbeit.",
      "P drei im Ziel. Champagner für dich.",
    ],
    "driver-changed": ["Ein Gegner hat den Fahrer gewechselt.", "Fahrerwechsel bei einem Gegner."],
    "push-now": ["Schlussrunden. Sprit sieht gut aus. Jetzt Attacke.", "Sprit ist gut. Jetzt Attacke.", "Sprit passt, Zeit zu pushen."],
    "drs-open": ["DRS ist offen.", "DRS offen."],
    "drs-closed": ["DRS ist zu.", "DRS zu."],
  },
  positionChange: {
    unknown: ["Position geändert.", "Positionswechsel."],
    current: (position) => [`${position}.`, `Du bist jetzt ${position}.`, `Jetzt ${position}.`],
    gainedOne: (position) => [`Schöner Überholvorgang, ${position}. Jetzt versuch, ihn abzuschütteln.`, `Guter Überholvorgang, auf ${position}. Jetzt Abstand aufbauen.`, `Starker Zug, ${position}. Jetzt Abstand herausfahren.`, `Schöner Überholvorgang, ${position}. Weiter pushen.`, `Guter Zug, hoch auf ${position}. Weiter pushen.`],
    gainedMany: (position, count) => [`${capitalize(count)} Plätze gutgemacht, ${position}. Super Arbeit, jetzt Abstand aufbauen.`, `${capitalize(count)} Plätze nach vorn, ${position}. Starke Fahrt, jetzt absetzen.`, `${position}, ${count} Plätze gewonnen. Brillant, jetzt versuch, Abstand rauszufahren.`],
    lost: (position, places, count) => [places === 1 ? `Einen Platz verloren, ${position}.` : `${capitalize(count)} Plätze verloren, ${position}.`, `Zurück auf ${position}.`, `${position}, ${count} zurück.`],
  },
  finalLap: (counted) => present("Letzte Runde.", "Letzte Runde, bring sie nach Hause.", counted ? `Letzte Runde, Runde ${counted.lap} von ${counted.total}.` : "Das ist die letzte Runde."),
  raceTime: (count) => {
    const phrase = minutes(count);
    return [`Noch ${phrase}.`, `${capitalize(phrase)} bis zum Ende.`, `${capitalize(phrase)} Restzeit.`];
  },
  fuel: {
    low: { generic: ["Sprit wird knapp.", "Der Sprit geht zur Neige.", "Sprit ist knapp, behalte ihn im Auge."], withLaps: (laps) => [`Sprit ist knapp, noch ${laps}.`, `Sprit wird knapp, noch ${laps}.`] },
    critical: { generic: ["Sprit ist kritisch.", "Sprit kritisch.", "Sprit ist kritisch."], withLaps: (laps) => [`Sprit ist kritisch, noch ${laps}.`, `Sprit kritisch, noch ${laps}.`] },
    save: ["Spar Sprit, sonst kommen wir nicht ins Ziel.", "Du musst Sprit sparen, um ins Ziel zu kommen.", "Wir sind etwas knapp mit Sprit. Lupfen und rollen lassen."],
    box: (shortfall) => shortfall
      ? [`Uns fehlt Sprit für ${shortfall}. Box in dieser Runde.`, `Der Sprit reicht nicht, uns fehlt Sprit für ${shortfall}. Box zum Tanken.`]
      : ["Der Sprit reicht nicht bis ins Ziel. Box in dieser Runde.", "Wir haben nicht genug Sprit bis ins Ziel. Box zum Tanken."],
    toFinish: (spare) => present(spare ? `Der Sprit reicht bis ins Ziel, ${spare} Reserve.` : undefined, "Der Sprit reicht jetzt bei diesem Verbrauch bis ins Ziel.", "Sprit passt bis ins Ziel."),
  },
  tires: {
    wheels: { frontLeft: "vorne links", frontRight: "vorne rechts", rearLeft: "hinten links", rearRight: "hinten rechts" },
    cliff: {
      one: (wheel) => [`Der Reifen ${wheel} bricht jetzt ein. Box in dieser Runde.`, `Der Reifen ${wheel} ist runter. Box für neue Reifen.`],
      many: ["Deine Reifen brechen jetzt ein. Box in dieser Runde.", "Die Reifen sind runter. Box für neue Reifen."],
    },
    dead: {
      one: (wheel) => [`Der Reifen ${wheel} ist tot. Box jetzt.`, `Der Reifen ${wheel} ist am Ende. Box, Box.`],
      many: ["Die Reifen sind tot. Box jetzt.", "Deine Reifen sind am Ende. Box, Box."],
    },
  },
  plan: {
    leads: {
      "replacement-plan-created": ["Neuer Plan erstellt.", "Wir haben einen neuen Plan gebaut.", "Neue Strategie steht."],
      "plan-switched": ["Neuer Plan gesetzt.", "Wechsel auf den neuen Plan.", "Der neue Plan ist aktiv."],
      "auto-plan-ready": ["Wir haben jetzt eine Strategie.", "Die Strategie steht.", "Wir haben eine Strategie ausgearbeitet."],
    },
    summary: (stops, nextStopLap) => {
      if (stops === 0) return "Keine Stopps mehr, fahr bis ins Ziel.";
      const count = stops === 1 ? "Ein Stopp" : `${capitalize(words(stops))} Stopps`;
      return `${count}${nextStopLap !== undefined ? `, Box in Runde ${words(nextStopLap)}` : ""}.`;
    },
  },
  raceFinished: {
    generic: ["Zielflagge, das war das Rennen.", "Das ist die Flagge, Rennen vorbei.", "Rennen vorbei, bring es nach Hause.", "Zielflagge, gute Leistung da draußen."],
    withPosition: (position) => [`Zielflagge. Du kommst als ${position} ins Ziel.`, `Das ist die Flagge, ${position}.`, `Rennen vorbei, du bist ${position}. Gute Leistung.`, `${position} im Ziel. Beim nächsten Mal wieder.`, `Zielflagge, ${position}. Bring es nach Hause.`],
  },
  gapRate: {
    gaining: (rate, gap) => gap ? `Du holst ${rate} auf den Vordermann auf, Abstand ${gap}.` : `Du holst ${rate} auf den Vordermann auf.`,
    losing: (rate, gap) => gap ? `Du verlierst ${rate} auf den Vordermann, Abstand ${gap}.` : `Du verlierst ${rate} auf den Vordermann.`,
  },
  gapRepeat: (gap) => `Jetzt ${gap} Abstand.`,
  gapNamed: {
    closingAhead: "Du kommst an {name} ran, Abstand {gap}.",
    growingAhead: "{name} vor dir zieht weg, Abstand {gap}.",
    closingBehind: "{name} hinter dir kommt näher, Abstand {gap}.",
    growingBehind: "Du ziehst weg, {gap} auf {name}.",
    gaining: "Du holst {rate} auf {name} auf, Abstand {gap}.",
    losing: "Du verlierst {rate} auf {name}, Abstand {gap}.",
    nowAhead: "{name} vor dir, {gap}.",
    nowBehind: "{name} hinter dir, {gap}.",
    carNumbered: "Auto {number}",
  },
  gaps: {
    "gap-ahead-closing": gapLine("Du kommst an das Auto vor dir heran, {gap} Abstand.", "Du holst auf das Auto vor dir auf.", "Du kommst näher ans Auto vor dir."),
    "gap-ahead-growing": gapLine("Das Auto vor dir fährt weg, {gap} Abstand.", "Das Auto vor dir fährt weg.", "Das Auto vor dir setzt sich ab."),
    "gap-behind-closing": gapLine("Das Auto hinter dir kommt näher, {gap} Abstand.", "Das Auto hinter dir holt auf.", "Auto hinter dir kommt näher."),
    "gap-behind-growing": gapLine("Du setzt dich ab, {gap} auf das Auto hinter dir.", "Du setzt dich vom Auto hinter dir ab.", "Das Auto hinter dir fällt zurück."),
    "gap-behind-still-closing": gapLine("Er holt weiter auf, {gap} Abstand.", "Er holt weiter auf.", "Er kommt weiter heran."),
    "gap-behind-still-closing-explicit": gapLine("Das Auto hinter dir holt weiter auf, {gap} Abstand.", "Das Auto hinter dir holt weiter auf.", "Das Auto hinter dir holt weiter auf."),
    "gap-ahead-still-closing": gapLine("Du holst weiter auf, {gap} Abstand.", "Du holst weiter auf.", "Du kommst weiter heran."),
    "gap-ahead-still-closing-explicit": gapLine("Du kommst weiter an das Auto vor dir heran, {gap} Abstand.", "Du kommst weiter an das Auto vor dir heran.", "Du kommst weiter an das Auto vor dir heran."),
    "gap-behind-still-growing": gapLine("Du setzt dich weiter ab, {gap} Abstand.", "Du setzt dich weiter ab.", "Du lässt ihn weiter stehen."),
    "gap-behind-still-growing-explicit": gapLine("Du setzt dich weiter vom Auto hinter dir ab, {gap} Abstand.", "Du setzt dich weiter vom Auto hinter dir ab.", "Du setzt dich weiter vom Auto hinter dir ab."),
    "gap-ahead-still-growing": gapLine("Er fährt weiter weg, {gap} Abstand.", "Er fährt weiter weg.", "Er setzt sich weiter ab."),
    "gap-ahead-still-growing-explicit": gapLine("Das Auto vor dir fährt weiter weg, {gap} Abstand.", "Das Auto vor dir fährt weiter weg.", "Das Auto vor dir fährt weiter weg."),
    "gap-ahead-reversed-growing": gapLine("Du verlierst ihn jetzt, {gap} Abstand.", "Du verlierst ihn jetzt.", "Er fährt dir jetzt davon."),
    "gap-ahead-reversed-growing-explicit": gapLine("Das Auto vor dir fährt wieder weg, {gap} Abstand.", "Das Auto vor dir fährt wieder weg.", "Das Auto vor dir fährt wieder weg."),
    "gap-ahead-reversed-closing": gapLine("Du kommst wieder an ihn heran, {gap} Abstand.", "Du kommst wieder an ihn heran.", "Du holst ihn wieder ein."),
    "gap-ahead-reversed-closing-explicit": gapLine("Du kommst wieder an das Auto vor dir heran, {gap} Abstand.", "Du kommst wieder an das Auto vor dir heran.", "Du kommst wieder an das Auto vor dir heran."),
    "gap-behind-reversed-growing": gapLine("Du setzt dich jetzt von ihm ab, {gap} Abstand.", "Du setzt dich jetzt von ihm ab.", "Du lässt ihn jetzt hinter dir."),
    "gap-behind-reversed-growing-explicit": gapLine("Du setzt dich jetzt vom Auto hinter dir ab, {gap} Abstand.", "Du setzt dich jetzt vom Auto hinter dir ab.", "Du setzt dich jetzt vom Auto hinter dir ab."),
    "gap-behind-reversed-closing": gapLine("Er kommt wieder auf dich zu, {gap} Abstand.", "Er kommt wieder auf dich zu.", "Er holt wieder auf."),
    "gap-behind-reversed-closing-explicit": gapLine("Das Auto hinter dir kommt wieder auf dich zu, {gap} Abstand.", "Das Auto hinter dir kommt wieder auf dich zu.", "Das Auto hinter dir kommt wieder auf dich zu."),
  },
  nextCarGap: (gap) => `Abstand zum nächsten Auto: ${gap}.`,
  battleAhead: (threeCars, gap) => {
    const lead = threeCars ? "Die drei Autos vor dir kämpfen miteinander" : "Die zwei Autos vor dir duellieren sich";
    return present(gap ? `${lead}, ${gap} vor dir. Hol sie dir.` : undefined, `${lead}. Hol sie dir.`);
  },
  lapPaceNeighbour: (side, faster, delta, estimated) =>
    [`Das Auto ${side === "ahead" ? "vor" : "hinter"} dir war in dieser Runde ${estimated ? "etwa " : ""}${delta} ${faster ? "schneller" : "langsamer"}.`],
  paceUpdate: (faster, delta) => faster
    ? [`Du bist ${delta} schneller als in der letzten Runde.`, `Das ist ${delta} schneller als letzte Runde.`, `Du liegst ${delta} vor der letzten Runde.`]
    : [`Du bist ${delta} langsamer als in der letzten Runde.`, `Das ist ${delta} langsamer als das Tempo der letzten Runde.`, `Du liegst ${delta} hinter der letzten Runde.`],
  multiclassBehind: ["Mehrklassen-Verkehr hinter dir.", "Verkehr hinter dir, andere Klasse.", "Achtung, Mehrklassen-Verkehr hinter dir."],
  multiclassFasterBehind: ["Schnellere Klasse hinter dir.", "Von hinten kommt ein schnelleres Auto, andere Klasse.", "Achtung, schnellere Klasse nähert sich von hinten."],
  incidentLimit: (remaining, one) => one
    ? ["Ein Incident-Punkt noch bis zum Limit.", "Vorsicht, noch ein Incident-Punkt übrig."]
    : [`${capitalize(remaining)} Incident-Punkte noch bis zum Limit.`, `Vorsicht, noch ${remaining} Incident-Punkte übrig.`],
  standingsPenalty: {
    player: { time: (amount) => [`Du hast eine Zeitstrafe bekommen: ${amount}. Versuch, sauber zu fahren.`], driveThrough: ["Du hast eine Durchfahrtsstrafe. Versuch, sauber zu fahren."], generic: ["Du hast eine Strafe. Versuch, sauber zu fahren."] },
    ahead: { time: (amount) => [`Zeitstrafe für das Auto vor dir: ${amount}.`], driveThrough: ["Das Auto vor dir hat eine Durchfahrtsstrafe."], generic: ["Das Auto vor dir hat eine Strafe."] },
    behind: { time: (amount) => [`Zeitstrafe für das Auto hinter dir: ${amount}.`], driveThrough: ["Das Auto hinter dir hat eine Durchfahrtsstrafe."], generic: ["Das Auto hinter dir hat eine Strafe."] },
  },
  paceLineup: {
    single: (row) => [`Stell dich in Reihe ${row} auf.`],
    left: (row) => [`Stell dich in Reihe ${row} auf, linke Spur.`, `Reihe ${row}, links.`],
    right: (row) => [`Stell dich in Reihe ${row} auf, rechte Spur.`, `Reihe ${row}, rechts.`],
  },
  gapRisk: {
    medium: "Oranges Risiko.",
    high: "Rotes Risiko.",
  },
  riskyDriver: {
    named: (name, ahead, level) => level === "high"
      ? [`Rotes Risiko, ${name} ${ahead ? "voraus" : "hinter dir"}.`]
      : [`Oranges Risiko, ${name} ${ahead ? "voraus" : "hinter dir"}.`],
    numbered: (number, ahead, level) => level === "high"
      ? [`Rotes Risiko, Auto ${number} ${ahead ? "voraus" : "hinter dir"}.`]
      : [`Oranges Risiko, Auto ${number} ${ahead ? "voraus" : "hinter dir"}.`],
    unnamed: {
      medium: { ahead: "Risiko Orange vor dir.", behind: "Risiko Orange hinter dir." },
      high: { ahead: "Risiko Rot vor dir.", behind: "Risiko Rot hinter dir." },
    },
  },
  hazards: {
    caution: { ahead: "Vorsicht voraus", left: "Vorsicht links", centre: "Vorsicht Mitte", right: "Vorsicht rechts" },
    metres: { 50: "fünfzig Meter", 100: "hundert Meter", 200: "zweihundert Meter", 300: "dreihundert Meter", 400: "vierhundert Meter", 500: "fünfhundert Meter" },
    blocked: "Strecke voraus blockiert. Langsam.",
    gap: { left: "Stehendes Auto voraus. Lücke links.", centre: "Stehendes Auto voraus. Lücke in der Mitte.", right: "Stehendes Auto voraus. Lücke rechts." },
    manyGap: { left: "Stehende Autos voraus. Lücke links.", centre: "Stehende Autos voraus. Lücke in der Mitte.", right: "Stehende Autos voraus. Lücke rechts." },
  },
  incident: {
    crash: "Vorfall voraus.",
    pileup: "Mehrfahrzeugvorfall voraus.",
    trackBlocked: "Strecke blockiert.",
    offTrack: "Autos neben der Strecke.",
    gap: { left: "Lücke links.", centre: "Lücke in der Mitte.", right: "Lücke rechts." },
  },
  flags: {
    black: ["Schwarze Flagge. Schwarze Flagge."],
    blue: ["Blaue Flagge."],
    green: ["Grüne Flagge.", "Wir sind grün."],
    yellow: ["Gelbe Flagge."],
    red: ["Rote Flagge."],
    white: ["Weiße Flagge."],
    checkered: ["Zielflagge."],
    penalty: ["Strafflagge gezeigt.", "Strafflagge."],
    black_white: ["Schwarz-weiße Flagge. Das ist eine Verwarnung, fahr sauber.", "Schwarz-weiße Flagge, du wurdest verwarnt. Achte auf die Streckenbegrenzung.", "Verwarnungsflagge, schwarz-weiß. Fahr sauberer."],
    red_yellow_stripes: ["Rutschige Strecke voraus, rot-gelbe Flagge.", "Rot-gelbe Flagge, die Oberfläche ist rutschig.", "Pass auf, rutschige Oberfläche voraus."],
    slow_down: ["Slow-Down-Strafe. Gib die Zeit zurück.", "Mach langsam, du musst eine Strafe absitzen."],
    debris: ["Teile auf der Strecke.", "Trümmerflagge, pass auf die Strecke auf."],
    mechanical: ["Mechanische Flagge. Box diese Runde zur Reparatur."],
    none: ["Flaggen aufgehoben.", "Die Strecke ist frei.", "Keine Flaggen mehr."],
  },
  flagSectorLine: (line, sectors) => sectors.length === 1
    ? `${line} in Sektor ${sectors[0]}.`
    : `${line} in Sektoren ${joinWords(sectors, "und")}.`,
  flagSectorClearLine: (cleared, remaining) => sectorClearLine({
    one: "Sektor {cleared} frei.",
    many: "Sektoren {cleared} frei.",
    oneOne: "Sektor {cleared} frei, Sektor {remaining} noch gelb.",
    oneMany: "Sektor {cleared} frei, Sektoren {remaining} noch gelb.",
    manyOne: "Sektoren {cleared} frei, Sektor {remaining} noch gelb.",
    manyMany: "Sektoren {cleared} frei, Sektoren {remaining} noch gelb.",
  }, cleared, remaining, "und"),
  flagFollowUp: (line) => `Jetzt ${line}`,
  damage: {
    bodyworkParts: { "front-bodywork": "die Front", "rear-bodywork": "das Heck", "left-bodywork": "die linke Seite", "right-bodywork": "die rechte Seite", bodywork: "die Karosserie" },
    grouped: {
      1: (parts) => `Leichte Schäden: ${joinWords(parts, "und")}. Fahr weiter.`,
      2: (parts) => `Schwere Schäden: ${joinWords(parts, "und")}.`,
      3: (parts) => `Kritische Schäden: ${joinWords(parts, "und")}. Box zur Reparatur.`,
    },
    allOver: { 1: "Leichte Schäden rundum am Auto. Fahr weiter.", 2: "Schwere Schäden rundum am Auto.", 3: "Kritischer Schaden am ganzen Auto." },
    groupedCritical: (parts) => `Kritischer Schaden: ${joinWords(parts, "und")}.`,
    critical: fillPart(["Schwerer Schaden: {part}.", "Übel erwischt: {part}. Mach langsam.", "Großer Schaden: {part}. Bring das Auto heim."]),
    heavyStop: fillPart(["{Part} ist stark beschädigt. Box zur Reparatur.", "{Part} ist schwer getroffen. Wir müssen an die Box.", "{Part} hält so nicht durch. Box zur Reparatur."]),
    parts: {
      "left side of the front wing": "die linke Seite des Frontflügels",
      "right side of the front wing": "die rechte Seite des Frontflügels",
      "rear wing": "der Heckflügel",
      floor: "der Unterboden",
      diffuser: "der Diffusor",
      sidepod: "der Seitenkasten",
      engine: "der Motor",
      gearbox: "das Getriebe",
      "front-left tyre": "der Reifen vorne links",
      "front-left brake": "die Bremse vorne links",
      "front-right tyre": "der Reifen vorne rechts",
      "front-right brake": "die Bremse vorne rechts",
      "rear-left tyre": "der Reifen hinten links",
      "rear-left brake": "die Bremse hinten links",
      "rear-right tyre": "der Reifen hinten rechts",
      "rear-right brake": "die Bremse hinten rechts",
      "front-left suspension": "die Radaufhängung vorne links",
      "front-right suspension": "die Radaufhängung vorne rechts",
      "rear-left suspension": "die Radaufhängung hinten links",
      "rear-right suspension": "die Radaufhängung hinten rechts",
      aero: "die Aerodynamik",
    },
    stage: {
      1: fillPart(["{Part} hat einen kleinen Schlag abbekommen, wir können weiterfahren.", "{Part} ist leicht beschädigt. Sollte weiter okay sein.", "{Part} hat einen leichten Treffer bekommen. Kein Grund zur Sorge.", "{Part} hat ein bisschen was abbekommen, mach weiter."]),
      2: fillPart(["{Part} sieht ziemlich schlecht aus.", "{Part} hat einen heftigen Schlag abbekommen.", "{Part} ist in schlechtem Zustand, geh behutsam damit um.", "{Part} sieht nicht gut aus, wir verlieren Performance."]),
      3: fillPart(["{Part} ist stark beschädigt. Box zur Reparatur.", "{Part} ist schwer getroffen. Wir müssen an die Box.", "{Part} ist kaputt. Box, Box.", "{Part} hält so nicht durch. Box zur Reparatur."]),
    },
    lines: {
      "drs-fault": ["Wir haben einen DRS-Fehler.", "DRS-Fehler gemeldet."],
      "ers-fault": ["Wir haben einen ERS-Fehler.", "ERS-Fehler gemeldet."],
      "engine-blown": ["Der Motor ist hochgegangen.", "Motorschaden, der Motor ist geplatzt."],
      "engine-seized": ["Der Motor ist festgefressen.", "Motorschaden, er ist festgefressen, stell das Auto sicher ab."],
      "front-bodywork": ["Ein paar Dellen vorne, wir können weiterfahren.", "Leichter Schaden vorne, nichts Ernstes."],
      "rear-bodywork": ["Ein paar Dellen hinten, wir können weiterfahren.", "Leichter Schaden hinten, nichts Ernstes."],
      "left-bodywork": ["Ein paar Dellen links, wir können weiterfahren.", "Leichter Schaden links, nichts Ernstes."],
      "right-bodywork": ["Ein paar Dellen rechts, wir können weiterfahren.", "Leichter Schaden rechts, nichts Ernstes."],
      bodywork: ["Ein paar Dellen am Auto, wir können weiterfahren.", "Leichter Schaden am Auto, nichts Ernstes."],
      "coolant-warning": ["Kühlmitteltemperatur ist hoch, behalte sie im Auge.", "Das Kühlmittel wird heiß."],
      "fuel-pressure-warning": ["Wir haben niedrigen Kraftstoffdruck.", "Warnung: Kraftstoffdruck ist niedrig."],
      "oil-pressure-warning": ["Wir haben niedrigen Öldruck.", "Warnung: Öldruck ist niedrig."],
      "engine-stalled": ["Du hast den Motor abgewürgt.", "Motor ist aus, versuch einen Neustart."],
      "oil-temperature-warning": ["Öltemperatur ist hoch, behalte sie im Auge.", "Das Öl wird heiß."],
      "required-repairs": ["Du hast Pflichtreparaturen abzuarbeiten.", "Pflichtreparaturen stehen an."],
      "optional-repairs": ["Wir haben Schaden, aber keine Pflichtreparaturen.", "Das Auto ist beschädigt, aber Reparaturen sind optional."],
      "front-left-tyre-flat": ["Reifen vorne links ist platt. Box in dieser Runde.", "Platten vorne links. Box in dieser Runde."],
      "front-left-wheel-detached": ["Rad vorne links ist abgefallen. Box in dieser Runde.", "Rad vorne links ist weg. Box in dieser Runde."],
      "front-right-tyre-flat": ["Reifen vorne rechts ist platt. Box in dieser Runde.", "Platten vorne rechts. Box in dieser Runde."],
      "front-right-wheel-detached": ["Rad vorne rechts ist abgefallen. Box in dieser Runde.", "Rad vorne rechts ist weg. Box in dieser Runde."],
      "rear-left-tyre-flat": ["Reifen hinten links ist platt. Box in dieser Runde.", "Platten hinten links. Box in dieser Runde."],
      "rear-left-wheel-detached": ["Rad hinten links ist abgefallen. Box in dieser Runde.", "Rad hinten links ist weg. Box in dieser Runde."],
      "rear-right-tyre-flat": ["Reifen hinten rechts ist platt. Box in dieser Runde.", "Platten hinten rechts. Box in dieser Runde."],
      "rear-right-wheel-detached": ["Rad hinten rechts ist abgefallen. Box in dieser Runde.", "Rad hinten rechts ist weg. Box in dieser Runde."],
    },
  },
  experiment: {
    version: (label) => {
      const number = /^v(\d+)$/i.exec(label)?.[1];
      return number === undefined ? `${label}.` : `Version ${number}.`;
    },
    cleanLaps: (count) => `${capitalize(word(count))} saubere Runden.`,
    rejected: {
      "track-limits": "Die zählt nicht. Track Limits.",
      "car-reset": "Die zählt nicht. Das Auto wurde zurückgesetzt.",
      "incomplete": "Die zählt nicht. Runde nicht vollständig.",
      "game-invalid": "Die zählt nicht. Das Spiel wertet sie als ungültig.",
      "pit-lap": "Die zählt nicht. Boxenrunde.",
      "session-type": "Die zählt nicht. Falscher Sessiontyp.",
      "unknown": "Die Runde zählt nicht.",
    },
    targetReached: (count) => `Das waren ${word(count)}. Komm rein, wenn du so weit bist.`,
    setupFound: "Setup gefunden.",
    lapCounted: (count, target) => `Runde zählt. ${capitalize(word(count))} von ${word(target)}.`,
  },
};
