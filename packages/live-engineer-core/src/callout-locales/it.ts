import { capitalize, fillPart, gapLine, joinWords, present, sectorClearLine, spokenLapTime, uncapitalize } from "./shared";
import type { CalloutLocale } from "./types";

const ONES = ["zero", "uno", "due", "tre", "quattro", "cinque", "sei", "sette", "otto", "nove", "dieci", "undici", "dodici", "tredici", "quattordici", "quindici", "sedici", "diciassette", "diciotto", "diciannove"] as const;
const TENS = ["", "", "venti", "trenta", "quaranta", "cinquanta", "sessanta", "settanta", "ottanta", "novanta"] as const;
const DIGITS = ONES.slice(0, 10);

function words(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 999) return "";
  if (value < 20) return ONES[value]!;
  if (value < 100) {
    const unit = value % 10;
    const tens = TENS[Math.floor(value / 10)]!;
    if (unit === 0) return tens;
    return `${unit === 1 || unit === 8 ? tens.slice(0, -1) : tens}${unit === 3 ? "tré" : ONES[unit]}`;
  }
  const hundreds = Math.floor(value / 100);
  const remainder = value % 100;
  const base = hundreds === 1 ? "cento" : `${ONES[hundreds]}cento`;
  if (remainder === 0) return base;
  if (remainder === 3) return `${base}tré`;
  return `${remainder >= 80 && remainder < 90 ? base.slice(0, -1) : base}${words(remainder)}`;
}
const minutes = (count: number): string => count === 1 ? "un minuto" : `${words(count)} minuti`;
const seconds = (count: number): string => count === 1 ? "un secondo" : `${words(count)} secondi`;
const lapWords = { words, minutes, digits: DIGITS, point: "virgola", flat: "precisi" };
const rhythm = (scope: "class" | "overall"): string => `ritmo ${scope === "class" ? "della classe" : "assoluto"}`;

const COUNT_WORDS = ["zero", "uno", "due", "tre", "quattro", "cinque", "sei", "sette", "otto", "nove", "dieci", "undici", "dodici", "tredici", "quattordici", "quindici", "sedici", "diciassette", "diciotto", "diciannove", "venti"];
const word = (count: number): string => COUNT_WORDS[count] ?? String(count);

export const it: CalloutLocale = {
  integerWords: words,
  digitWords: DIGITS,
  scopeTitle: { class: "Classe", overall: "Assoluto" },
  delta: {
    underTenth: "meno di un decimo",
    oneTenth: "un decimo",
    half: "mezzo secondo",
    tenths: (count) => `${ONES[count]} decimi`,
    oneSecond: "un secondo",
    seconds: (whole, fraction) => fraction ? `${words(whole)} virgola ${DIGITS[fraction]} secondi` : `${words(whole)} secondi`,
    fallback: (seconds) => `${seconds} secondi`,
  },
  laps: { lessThanOne: "meno di un giro", about: (count) => count === 1 ? "circa un giro" : `circa ${words(count)} giri` },
  gapTime: (m, s) => s === 0 ? minutes(m) : `${minutes(m)} ${seconds(s)}`,
  lapTime: {
    spoken: (m, s, t) => spokenLapTime(lapWords, m, s, t),
    variants: (spoken) => [`Tempo sul giro, ${spoken}.`, `Il tuo giro è stato ${spoken}.`, `Questo giro, ${spoken}.`],
  },
  pace: {
    fastest: {
      class: ["Il più veloce della classe.", "Sei il più veloce della classe.", "Il migliore della classe."],
      overall: ["Il più veloce in assoluto.", "Sei il più veloce in assoluto.", "Il migliore in assoluto."],
    },
    setting: ["Stai dettando il ritmo gara.", "Stai dettando il ritmo.", "Il ritmo gara è tuo."],
    within: (delta, scope) => [`Sei a ${delta} dal ${rhythm(scope)}.`, `${capitalize(delta)} dal ${rhythm(scope)}.`, `Hai ${delta} di ritardo rispetto al ${rhythm(scope)}.`],
    off: (delta, scope) => [`Il tuo giro era a ${delta} dal ${rhythm(scope)}.`, `${capitalize(delta)} dal ${rhythm(scope)} in quel giro.`, `Quel giro era a ${delta} dal ${rhythm(scope)}.`],
    outlier: (delta, scope) => [`Quel giro era a ${delta} dal ${rhythm(scope)}.`, `Il tuo giro era a ${delta} dal ${rhythm(scope)}.`, `${capitalize(delta)} dal ${rhythm(scope)} in quel giro.`],
  },
  opponentLap: {
    same: ["Stesso ritmo dell'avversario nell'ultimo giro.", "Hai pareggiato l'avversario nell'ultimo giro."],
    opponentFaster: (spoken) => [`Nell'ultimo giro l'avversario ha fatto ${spoken} meglio di te.`, `L'avversario era più veloce di ${spoken} nell'ultimo giro.`, `Lui ha fatto ${spoken} meglio di te nell'ultimo giro.`],
    youFaster: (spoken) => [`Nell'ultimo giro hai fatto ${spoken} meglio di lui.`, `Eri più veloce di ${spoken} nell'ultimo giro.`, `Gli hai tolto ${spoken} nell'ultimo giro.`],
  },
  radioCheck: "Controllo radio.",
  greeting: ["Ehi, sono il tuo ingegnere. Resto in radio con te. Andiamo a correre.", "La radio è attiva, ti sento. Facciamo una bella gara."],
  engineerQuestion: {
    checking: ["Controllo.", "Fammi controllare.", "Un attimo, controllo subito."],
    failures: {
      "no-live-session": "Al momento non ho dati in diretta.",
      "missing-provider": "Prima mi serve un modello di IA. Scegline uno nelle impostazioni.",
      "provider-failed": "Scusa, non sono riuscito ad avere una risposta. Chiedimelo di nuovo.",
      timeout: "Ci è voluto troppo. Chiedimelo di nuovo.",
      cancelled: "Ok, lascia stare.",
      "session-changed": "La sessione è cambiata. Chiedimelo di nuovo.",
    },
  },
  previewLines: {
    "tires-cold": "Le gomme sono fredde.",
    "tires-optimal": "Le gomme sono ottimali.",
    "pit-this-lap": "Box questo giro.",
    "pit-pit-pit": "Box, box, box.",
  },
  spotter: {
    clear: "Libero.",
    "car-left": "Auto a sinistra.",
    "car-right": "Auto a destra.",
    "still-there": "Ancora lì.",
    "three-wide-left": "Tre di fianco, a sinistra.",
    "three-wide-right": "Tre di fianco, a destra.",
    "clear-left": "Sinistra libera.",
    "clear-right": "Destra libera.",
  },
  compose: { joiners: [" ", ", e ", "; "], lowercaseStart: /^\p{Lu}\p{Ll}+/u },
  position: (value) => `P ${words(value)}`,
  encouragement: {
    personalBest: ["Record personale!", "Nuovo giro migliore, grande guida!", "Brillante, il più veloce finora!"],
    fasterPrefix: ["Bene, è più veloce.", "Bene, giro più veloce.", "Continua a spingere, è più veloce."],
    fasterSuffix: ["È più veloce.", "Bel lavoro, continua a spingere.", "Meglio, continua così."],
  },
  fixed: {
    "pre-lights": ["Preparati alla partenza.", "Procedura di partenza, resta concentrato.", "Ci siamo quasi. Preparati."],
    "green-flag": ["Bandiera verde.", "Siamo in verde.", "Verde, verde, verde."],
    "lap-completed": ["Giro completato.", "Giro concluso.", "Questo è il giro."],
    "lap-invalidated": ["Giro invalidato.", "Quel giro non conterà.", "Giro cancellato."],
    "track-cut": ["Limiti della pista. Guida pulito.", "Lì hai tagliato. Tieni i giri puliti.", "Eri fuori pista. Resta dentro le righe."],
    "opponent-lap-completed": ["Un avversario ha completato un giro.", "Un avversario ha appena tagliato il traguardo."],
    "multiclass-traffic": ["Traffico multiclasse davanti.", "Traffico davanti, classe diversa.", "Attenzione, traffico multiclasse davanti."],
    "heavy-traffic-ahead": ["Traffico intenso più avanti.", "Si sta formando traffico più avanti.", "Attenzione, traffico intenso più avanti."],
    "penalty-issued": ["Penalità assegnata.", "Hai preso una penalità.", "Abbiamo una penalità."],
    "strategy-pending": ["Monitoriamo l'auto e prepariamo una strategia.", "Tu guida forte, ti dico io quando avremo una strategia.", "Concentrati sulla guida, ti avviso se la strategia cambia."],
    "flag-change": ["Bandiera cambiata.", "Cambio di bandiera."],
    "pit-this-lap": ["Box questo giro.", "Rientra ai box in questo giro."],
    "pit-pit-pit": ["Box, box, box."],
    "tyres-cold": ["Le gomme sono fredde.", "Le gomme sono ancora fredde.", "Gomme fredde, dai loro un po' di calore."],
    "tyres-hot": ["Le gomme sono calde.", "Le gomme stanno scaldando troppo.", "Attenzione, le gomme sono calde."],
    "tyres-cooking": ["Le gomme si stanno surriscaldando.", "Le gomme stanno cuocendo.", "Stai surriscaldando le gomme."],
    "water-temperature-hot": ["La temperatura dell'acqua è alta.", "Temperatura acqua alta.", "Tieni d'occhio la temperatura dell'acqua, è alta."],
    "water-temperature-clear": ["La temperatura dell'acqua è a posto.", "La temperatura dell'acqua è tornata normale."],
    "rain-changed": ["Le condizioni di pioggia sono cambiate.", "La pioggia sta cambiando.", "La pioggia è cambiata."],
    "session-ended": ["Sessione terminata.", "Questa era la sessione.", "La sessione è finita."],
    "race-finished-p1": [
      "Vai! P uno, l'hai vinta!",
      "È la vittoria! P uno, guida brillante!",
      "Sì! P uno! Che gara!",
      "Vincitore! P uno, assolutamente mostruoso.",
      "Ce l'hai fatta, P uno! Inchinati.",
      "Bandiera a scacchi e la vittoria è tua. P uno!",
      "Vittoria in gara! Lavoro fantastico là fuori.",
      "P uno, P uno! Guida perfetta.",
    ],
    "race-finished-p2": [
      "P due, ottima guida. Secondo posto.",
      "Bandiera a scacchi, P due. Gran risultato.",
      "P due sul traguardo. Bel lavoro.",
      "Secondo posto, P due. Punti solidi oggi.",
      "P due, così vicino. Ottimo impegno.",
      "È P due. Bella gara, guidata bene.",
      "P due, sul podio. Bel lavoro.",
    ],
    "race-finished-p3": [
      "P tre, è un podio! Ben fatto.",
      "Podio! P tre alla bandiera.",
      "P tre, sul podio. Bel lavoro.",
      "Terzo posto, P tre. Bella lotta.",
      "P tre, questo podio lo prendiamo.",
      "È P tre, un podio. Ottimo lavoro.",
      "P tre sul traguardo. Champagne per te.",
    ],
    "driver-changed": ["Un avversario ha cambiato pilota.", "Cambio pilota per un avversario."],
    "push-now": ["Ultimi giri. Il carburante è a posto. Spingi adesso.", "Carburante a posto. Spingi adesso.", "Carburante ok, è ora di spingere."],
    "drs-open": ["Il DRS è aperto.", "DRS aperto."],
    "drs-closed": ["Il DRS è chiuso.", "DRS chiuso."],
  },
  positionChange: {
    unknown: ["Posizione cambiata.", "Cambio di posizione."],
    current: (position) => [`${position}.`, `Ora sei ${position}.`, `Adesso ${position}.`],
    gainedOne: (position) => [`Bel sorpasso, ${position}. Ora prova a staccarlo.`, `Ottimo sorpasso, sali ${position}. Ora costruisci un vantaggio.`, `Gran mossa, ${position}. Ora crea un distacco.`, `Bel sorpasso, ${position}. Continua a spingere.`, `Bella mossa, sali ${position}. Continua a spingere.`],
    gainedMany: (position, count) => [`${capitalize(count)} posizioni guadagnate, ${position}. Ottimo lavoro, ora costruisci un vantaggio.`, `Sali di ${count}, ${position}. Bella guida, ora allunga.`, `${position}, su di ${count}. Brillante, ora prova a staccarli.`],
    lost: (position, places, count) => [places === 1 ? `Persa una posizione, ${position}.` : `${capitalize(count)} posizioni perse, ${position}.`, `Scendi a ${position}.`, `${position}, giù di ${count}.`],
  },
  finalLap: (counted) => present("Ultimo giro.", "Ultimo giro, portala a casa.", counted ? `Ultimo giro, giro ${counted.lap} di ${counted.total}.` : "Questo è l'ultimo giro."),
  raceTime: (count) => {
    const phrase = minutes(count);
    return [`${capitalize(phrase)} al termine.`, `${capitalize(phrase)} rimanenti.`, `Ancora ${phrase}.`];
  },
  fuel: {
    low: { generic: ["Il carburante è basso.", "Il carburante sta calando.", "Carburante basso, attenzione."], withLaps: (laps) => [`Carburante basso, ne hai per ${laps}.`, `Il carburante sta calando, ne hai per ${laps}.`] },
    critical: { generic: ["Il carburante è critico.", "Carburante critico.", "Il carburante è critico."], withLaps: (laps) => [`Carburante critico, ne hai per ${laps}.`, `Il carburante è critico, ne hai per ${laps}.`] },
    save: ["Risparmia benzina o non finiamo la gara.", "Devi risparmiare benzina per arrivare al traguardo.", "Siamo un po' corti di benzina. Alza e veleggia."],
    box: (shortfall) => shortfall
      ? [`Ci manca benzina per ${shortfall}. Box in questo giro.`, `La benzina non basta, ci manca per ${shortfall}. Box per rifornire.`]
      : ["La benzina non basta fino alla fine. Box in questo giro.", "Non abbiamo benzina per finire. Box per rifornire."],
    toFinish: (spare) => present(spare ? `Hai abbastanza carburante per finire, con ${spare} di margine.` : undefined, "Ora hai abbastanza carburante per finire a questo consumo.", "Il carburante basta fino al traguardo."),
  },
  tires: {
    wheels: { frontLeft: "anteriore sinistra", frontRight: "anteriore destra", rearLeft: "posteriore sinistra", rearRight: "posteriore destra" },
    cliff: {
      one: (wheel) => [`La gomma ${wheel} è al limite. Box in questo giro.`, `La gomma ${wheel} è usurata. Box per le gomme.`],
      many: ["Le tue gomme sono al limite. Box in questo giro.", "Le gomme sono usurate. Box per cambiarle."],
    },
    dead: {
      one: (wheel) => [`La gomma ${wheel} è morta. Box adesso.`, `La gomma ${wheel} è finita. Box, box.`],
      many: ["Le gomme sono morte. Box adesso.", "Le tue gomme sono finite. Box, box."],
    },
  },
  plan: {
    leads: {
      "replacement-plan-created": ["Nuovo piano creato.", "Abbiamo costruito un nuovo piano.", "Nuova strategia pronta."],
      "plan-switched": ["Nuovo piano impostato.", "Passiamo al nuovo piano.", "Il nuovo piano è attivo."],
      "auto-plan-ready": ["Ora abbiamo una strategia.", "La strategia è pronta.", "Abbiamo definito una strategia."],
    },
    summary: (stops, nextStopLap) => {
      if (stops === 0) return "Niente più soste, vai fino al traguardo.";
      const count = stops === 1 ? "Una sosta" : `${capitalize(words(stops))} soste`;
      return `${count}${nextStopLap !== undefined ? `, ai box al giro ${words(nextStopLap)}` : ""}.`;
    },
  },
  raceFinished: {
    generic: ["Bandiera a scacchi, la gara è finita.", "Ecco la bandiera, gara finita.", "Gara finita, portala a casa.", "Bandiera a scacchi, buon impegno là fuori."],
    withPosition: (position) => [`Bandiera a scacchi. Chiudi ${position}.`, `Ecco la bandiera, ${position}.`, `Gara finita, sei ${position}. Buon impegno.`, `${position} al traguardo. Ci riproviamo la prossima volta.`, `Bandiera a scacchi, ${position}. Portala a casa.`],
  },
  gapRate: {
    gaining: (rate, gap) => gap ? `Guadagni ${rate} su quello davanti, distacco ${gap}.` : `Guadagni ${rate} su quello davanti.`,
    losing: (rate, gap) => gap ? `Perdi ${rate} da quello davanti, distacco ${gap}.` : `Perdi ${rate} da quello davanti.`,
  },
  gapRepeat: (gap) => `Ora ${gap} di distacco.`,
  gapNamed: {
    closingAhead: "Stai recuperando su {name}, distacco {gap}.",
    growingAhead: "{name} davanti sta scappando, distacco {gap}.",
    closingBehind: "{name} dietro si avvicina, distacco {gap}.",
    growingBehind: "Stai scappando, {gap} su {name}.",
    gaining: "Guadagni {rate} su {name}, distacco {gap}.",
    losing: "Perdi {rate} su {name}, distacco {gap}.",
    nowAhead: "{name} davanti, {gap}.",
    nowBehind: "{name} dietro, {gap}.",
    carNumbered: "vettura {number}",
  },
  gaps: {
    "gap-ahead-closing": gapLine("Stai recuperando sull'auto davanti, a {gap}.", "Stai riducendo il distacco dall'auto davanti.", "Stai recuperando sull'auto davanti."),
    "gap-ahead-growing": gapLine("L'auto davanti si sta allontanando, a {gap}.", "L'auto davanti si sta allontanando.", "L'auto davanti sta scappando."),
    "gap-behind-closing": gapLine("L'auto dietro si avvicina, a {gap}.", "L'auto dietro si sta avvicinando.", "Auto dietro in avvicinamento."),
    "gap-behind-growing": gapLine("Ti stai allontanando, {gap} sull'auto dietro.", "Ti stai allontanando dall'auto dietro.", "L'auto dietro sta perdendo terreno."),
    "gap-behind-still-closing": gapLine("Sta ancora recuperando su di te, a {gap}.", "Sta ancora recuperando su di te.", "Si sta ancora avvicinando."),
    "gap-behind-still-closing-explicit": gapLine("L'auto dietro si sta ancora avvicinando, a {gap}.", "L'auto dietro si sta ancora avvicinando.", "L'auto dietro si sta ancora avvicinando."),
    "gap-ahead-still-closing": gapLine("Lo stai ancora riprendendo, a {gap}.", "Lo stai ancora riprendendo.", "Lo stai ancora stringendo."),
    "gap-ahead-still-closing-explicit": gapLine("Stai ancora recuperando sull'auto davanti, a {gap}.", "Stai ancora recuperando sull'auto davanti.", "Stai ancora recuperando sull'auto davanti."),
    "gap-behind-still-growing": gapLine("Ti stai ancora allontanando da lui, a {gap}.", "Ti stai ancora allontanando da lui.", "Lo stai ancora staccando."),
    "gap-behind-still-growing-explicit": gapLine("Ti stai ancora allontanando dall'auto dietro, a {gap}.", "Ti stai ancora allontanando dall'auto dietro.", "Ti stai ancora allontanando dall'auto dietro."),
    "gap-ahead-still-growing": gapLine("Sta ancora scappando, a {gap}.", "Sta ancora scappando.", "Continua ad allungare."),
    "gap-ahead-still-growing-explicit": gapLine("L'auto davanti sta ancora scappando, a {gap}.", "L'auto davanti sta ancora scappando.", "L'auto davanti sta ancora scappando."),
    "gap-ahead-reversed-growing": gapLine("Ora lo stai perdendo, a {gap}.", "Ora lo stai perdendo.", "Ora ti sta sfuggendo."),
    "gap-ahead-reversed-growing-explicit": gapLine("L'auto davanti si sta di nuovo allontanando, a {gap}.", "L'auto davanti si sta di nuovo allontanando.", "L'auto davanti si sta di nuovo allontanando."),
    "gap-ahead-reversed-closing": gapLine("Lo stai riprendendo di nuovo, a {gap}.", "Lo stai riprendendo di nuovo.", "Lo stai riagganciando."),
    "gap-ahead-reversed-closing-explicit": gapLine("Stai riprendendo di nuovo l'auto davanti, a {gap}.", "Stai riprendendo di nuovo l'auto davanti.", "Stai riprendendo di nuovo l'auto davanti."),
    "gap-behind-reversed-growing": gapLine("Ora ti stai allontanando da lui, a {gap}.", "Ora ti stai allontanando da lui.", "Ora lo stai staccando."),
    "gap-behind-reversed-growing-explicit": gapLine("Ora ti stai allontanando dall'auto dietro, a {gap}.", "Ora ti stai allontanando dall'auto dietro.", "Ora ti stai allontanando dall'auto dietro."),
    "gap-behind-reversed-closing": gapLine("Sta tornando su di te, a {gap}.", "Sta tornando su di te.", "Si sta avvicinando di nuovo."),
    "gap-behind-reversed-closing-explicit": gapLine("L'auto dietro sta tornando su di te, a {gap}.", "L'auto dietro sta tornando su di te.", "L'auto dietro sta tornando su di te."),
  },
  nextCarGap: (gap) => `Il distacco dall'auto davanti è di ${gap}.`,
  battleAhead: (threeCars, gap) => {
    const lead = threeCars ? "Le tre auto davanti stanno lottando" : "Le due auto davanti si stanno contendendo la posizione";
    return present(gap ? `${lead}, a ${gap} da te. Vai a prenderle.` : undefined, `${lead}. Vai a prenderle.`);
  },
  lapPaceNeighbour: (side, faster, delta, estimated) =>
    [`L'auto ${side === "ahead" ? "davanti" : "dietro"} è stata ${faster ? "più veloce" : "più lenta"} di ${estimated ? "circa " : ""}${delta} in quel giro.`],
  paceUpdate: (faster, delta) => faster
    ? [`Sei ${delta} più veloce del giro precedente.`, `È ${delta} più veloce del giro precedente.`, `Hai ${delta} di vantaggio sul giro precedente.`]
    : [`Sei ${delta} più lento del giro precedente.`, `È ${delta} sotto il ritmo del giro precedente.`, `Hai ${delta} di svantaggio rispetto al giro precedente.`],
  multiclassBehind: ["Traffico multiclasse dietro.", "Traffico dietro, classe diversa.", "Attenzione, traffico multiclasse dietro."],
  multiclassFasterBehind: ["Classe più veloce dietro.", "Auto più veloce in arrivo da dietro, classe diversa.", "Occhio, classe più veloce in avvicinamento da dietro."],
  incidentLimit: (remaining, one) => one
    ? ["Un punto incidente rimasto prima del limite.", "Attento, ti resta un punto incidente."]
    : [`${capitalize(remaining)} punti incidente rimasti prima del limite.`, `Attento, ti restano ${remaining} punti incidente.`],
  standingsPenalty: {
    player: { time: (amount) => [`Hai preso una penalità di tempo: ${amount}. Cerca di guidare pulito.`], driveThrough: ["Hai un drive-through da scontare. Cerca di guidare pulito."], generic: ["Hai una penalità. Cerca di guidare pulito."] },
    ahead: { time: (amount) => [`Penalità di tempo per l'auto davanti: ${amount}.`], driveThrough: ["L'auto davanti ha un drive-through."], generic: ["L'auto davanti ha una penalità."] },
    behind: { time: (amount) => [`Penalità di tempo per l'auto dietro: ${amount}.`], driveThrough: ["L'auto dietro ha un drive-through."], generic: ["L'auto dietro ha una penalità."] },
  },
  paceLineup: {
    single: (row) => [`Schierati in fila ${row}.`],
    left: (row) => [`Schierati in fila ${row}, corsia sinistra.`, `Fila ${row}, a sinistra.`],
    right: (row) => [`Schierati in fila ${row}, corsia destra.`, `Fila ${row}, a destra.`],
  },
  gapRisk: {
    medium: "Rischio arancione.",
    high: "Rischio rosso.",
  },
  riskyDriver: {
    named: (name, ahead, level) => level === "high"
      ? [`Rischio rosso, ${name} ${ahead ? "davanti" : "dietro"}.`]
      : [`Rischio arancione, ${name} ${ahead ? "davanti" : "dietro"}.`],
    numbered: (number, ahead, level) => level === "high"
      ? [`Rischio rosso, auto ${number} ${ahead ? "davanti" : "dietro"}.`]
      : [`Rischio arancione, auto ${number} ${ahead ? "davanti" : "dietro"}.`],
    unnamed: {
      medium: { ahead: "Rischio arancione davanti.", behind: "Rischio arancione dietro." },
      high: { ahead: "Rischio rosso davanti.", behind: "Rischio rosso dietro." },
    },
  },
  hazards: {
    caution: { ahead: "Attento avanti", left: "Attento a sinistra", centre: "Attento al centro", right: "Attento a destra" },
    metres: { 50: "cinquanta metri", 100: "cento metri", 200: "duecento metri", 300: "trecento metri", 400: "quattrocento metri", 500: "cinquecento metri" },
    blocked: "Pista bloccata davanti. Rallenta.",
    gap: { left: "Auto ferma davanti. Varco a sinistra.", centre: "Auto ferma davanti. Varco in mezzo.", right: "Auto ferma davanti. Varco a destra." },
    manyGap: { left: "Auto ferme davanti. Varco a sinistra.", centre: "Auto ferme davanti. Varco in mezzo.", right: "Auto ferme davanti. Varco a destra." },
  },
  incident: {
    crash: "Incidente davanti.",
    pileup: "Incidente multiplo davanti.",
    trackBlocked: "Pista bloccata.",
    offTrack: "Auto fuori pista.",
    gap: { left: "Varco a sinistra.", centre: "Varco in mezzo.", right: "Varco a destra." },
  },
  flags: {
    black: ["Bandiera nera. Bandiera nera."],
    blue: ["Bandiera blu."],
    green: ["Bandiera verde.", "Siamo in verde."],
    yellow: ["Bandiera gialla."],
    red: ["Bandiera rossa."],
    white: ["Bandiera bianca."],
    checkered: ["Bandiera a scacchi."],
    penalty: ["Bandiera di penalità esposta.", "Bandiera di penalità."],
    black_white: ["Bandiera bianca e nera. È un avvertimento, guida pulito.", "Bandiera bianca e nera, sei stato avvertito. Attento ai limiti della pista.", "Bandiera di avvertimento, bianca e nera. Guida più pulito."],
    red_yellow_stripes: ["Pista scivolosa davanti, bandiera a strisce rosse e gialle.", "Bandiera a strisce rosse e gialle, la superficie è scivolosa.", "Attenzione, superficie scivolosa davanti."],
    slow_down: ["Penalità slow down. Restituisci il tempo.", "Rallenta, hai una penalità da scontare."],
    debris: ["Detriti in pista.", "Bandiera detriti, occhio alla pista."],
    mechanical: ["Bandiera meccanica. Rientra ai box in questo giro per le riparazioni."],
    none: ["Bandiere tolte.", "Via libera, niente bandiere.", "Niente più bandiere."],
  },
  flagSectorLine: (line, sectors) => sectors.length === 1
    ? `${line} nel settore ${sectors[0]}.`
    : `${line} nei settori ${joinWords(sectors, "e")}.`,
  flagSectorClearLine: (cleared, remaining) => sectorClearLine({
    one: "Settore {cleared} libero.",
    many: "Settori {cleared} liberi.",
    oneOne: "Settore {cleared} libero, settore {remaining} ancora giallo.",
    oneMany: "Settore {cleared} libero, settori {remaining} ancora gialli.",
    manyOne: "Settori {cleared} liberi, settore {remaining} ancora giallo.",
    manyMany: "Settori {cleared} liberi, settori {remaining} ancora gialli.",
  }, cleared, remaining, "e"),
  flagFollowUp: (line) => `Ora ${uncapitalize(line)}`,
  damage: {
    bodyworkParts: { "front-bodywork": "l'anteriore", "rear-bodywork": "il posteriore", "left-bodywork": "il lato sinistro", "right-bodywork": "il lato destro", bodywork: "la carrozzeria" },
    grouped: {
      1: (parts) => `Danni lievi: ${joinWords(parts, "e")}. Continua.`,
      2: (parts) => `Danni gravi: ${joinWords(parts, "e")}.`,
      3: (parts) => `Danni critici: ${joinWords(parts, "e")}. Box per riparare.`,
    },
    allOver: { 1: "Danni lievi su tutta la macchina. Continua.", 2: "Danni gravi su tutta la macchina.", 3: "Danni critici su tutta la macchina." },
    groupedCritical: (parts) => `Danni critici: ${joinWords(parts, "e")}.`,
    critical: fillPart(["Danni gravi: {part}.", "Brutta situazione: {part}. Vacci piano.", "Grosso danno: {part}. Porta la macchina a casa."]),
    heavyStop: fillPart(["{Part} è in condizioni critiche. Rientra ai box per le riparazioni.", "{Part} ha subito danni gravi. Dobbiamo rientrare ai box.", "{Part} ha danni critici. Rientra ai box per riparare."]),
    parts: {
      "left side of the front wing": "la parte sinistra dell'ala anteriore",
      "right side of the front wing": "la parte destra dell'ala anteriore",
      "rear wing": "l'ala posteriore",
      floor: "il fondo",
      diffuser: "il diffusore",
      sidepod: "il sidepod",
      engine: "il motore",
      gearbox: "il cambio",
      "front-left tyre": "la gomma anteriore sinistra",
      "front-left brake": "il freno anteriore sinistro",
      "front-right tyre": "la gomma anteriore destra",
      "front-right brake": "il freno anteriore destro",
      "rear-left tyre": "la gomma posteriore sinistra",
      "rear-left brake": "il freno posteriore sinistro",
      "rear-right tyre": "la gomma posteriore destra",
      "rear-right brake": "il freno posteriore destro",
      "front-left suspension": "la sospensione anteriore sinistra",
      "front-right suspension": "la sospensione anteriore destra",
      "rear-left suspension": "la sospensione posteriore sinistra",
      "rear-right suspension": "la sospensione posteriore destra",
      aero: "l'aerodinamica",
    },
    stage: {
      1: fillPart(["{Part} ha preso una piccola botta, possiamo continuare.", "{Part} ha un danno lieve, niente di grave.", "{Part} ha preso un colpo leggero. Nessuna preoccupazione.", "{Part} ha qualche danno, vai avanti."]),
      2: fillPart(["{Part} ha un brutto aspetto.", "{Part} ha preso una botta forte.", "{Part} è in cattive condizioni, gestiscilo.", "{Part} non ha un bell'aspetto, stiamo perdendo prestazioni."]),
      3: fillPart(["{Part} è in condizioni critiche. Rientra ai box per le riparazioni.", "{Part} ha subito danni gravi. Dobbiamo rientrare ai box.", "{Part} non reggerà così. Box, box.", "{Part} ha danni critici. Rientra ai box per riparare."]),
    },
    lines: {
      "drs-fault": ["Abbiamo un guasto al DRS.", "Guasto DRS segnalato."],
      "ers-fault": ["Abbiamo un guasto all'ERS.", "Guasto ERS segnalato."],
      "engine-blown": ["Il motore è saltato.", "Rottura del motore, è esploso."],
      "engine-seized": ["Il motore si è grippato.", "Motore grippato, fermati in sicurezza."],
      "front-bodywork": ["Qualche ammaccatura davanti, possiamo continuare.", "Danno lieve davanti, niente di grave."],
      "rear-bodywork": ["Qualche ammaccatura dietro, possiamo continuare.", "Danno lieve dietro, niente di grave."],
      "left-bodywork": ["Qualche ammaccatura a sinistra, possiamo continuare.", "Danno lieve a sinistra, niente di grave."],
      "right-bodywork": ["Qualche ammaccatura a destra, possiamo continuare.", "Danno lieve a destra, niente di grave."],
      bodywork: ["Qualche ammaccatura sulla vettura, possiamo continuare.", "Danno lieve sulla vettura, niente di grave."],
      "coolant-warning": ["La temperatura del liquido di raffreddamento è alta, tienila d'occhio.", "Il liquido di raffreddamento si scalda."],
      "fuel-pressure-warning": ["Abbiamo bassa pressione del carburante.", "Avviso: pressione del carburante bassa."],
      "oil-pressure-warning": ["Abbiamo bassa pressione dell'olio.", "Avviso: pressione dell'olio bassa."],
      "engine-stalled": ["Hai spento il motore.", "Motore spento, prova a riavviarlo."],
      "oil-temperature-warning": ["La temperatura dell'olio è alta, tienila d'occhio.", "L'olio si sta scaldando."],
      "required-repairs": ["Hai riparazioni obbligatorie da scontare.", "Riparazioni obbligatorie in sospeso."],
      "optional-repairs": ["Abbiamo dei danni, ma nessuna riparazione obbligatoria.", "La macchina è danneggiata, ma le riparazioni sono facoltative."],
      "front-left-tyre-flat": ["La gomma anteriore sinistra è a terra. Box in questo giro.", "Foratura anteriore sinistra. Box in questo giro."],
      "front-left-wheel-detached": ["La ruota anteriore sinistra si è staccata. Box in questo giro.", "Ruota anteriore sinistra persa. Box in questo giro."],
      "front-right-tyre-flat": ["La gomma anteriore destra è a terra. Box in questo giro.", "Foratura anteriore destra. Box in questo giro."],
      "front-right-wheel-detached": ["La ruota anteriore destra si è staccata. Box in questo giro.", "Ruota anteriore destra persa. Box in questo giro."],
      "rear-left-tyre-flat": ["La gomma posteriore sinistra è a terra. Box in questo giro.", "Foratura posteriore sinistra. Box in questo giro."],
      "rear-left-wheel-detached": ["La ruota posteriore sinistra si è staccata. Box in questo giro.", "Ruota posteriore sinistra persa. Box in questo giro."],
      "rear-right-tyre-flat": ["La gomma posteriore destra è a terra. Box in questo giro.", "Foratura posteriore destra. Box in questo giro."],
      "rear-right-wheel-detached": ["La ruota posteriore destra si è staccata. Box in questo giro.", "Ruota posteriore destra persa. Box in questo giro."],
    },
  },
  experiment: {
    version: (label) => {
      const number = /^v(\d+)$/i.exec(label)?.[1];
      return number === undefined ? `${label}.` : `Versione ${number}.`;
    },
    cleanLaps: (count) => `${capitalize(word(count))} giri puliti.`,
    rejected: {
      "track-limits": "Quello non conta. Limiti della pista.",
      "car-reset": "Quello non conta. L'auto è stata riposizionata.",
      "incomplete": "Quello non conta. Giro incompleto.",
      "game-invalid": "Quello non conta. Il gioco l'ha annullato.",
      "pit-lap": "Quello non conta. Giro dei box.",
      "session-type": "Quello non conta. Tipo di sessione sbagliato.",
      "unknown": "Questo giro non conta.",
    },
    targetReached: (count) => `Sono ${word(count)}. Rientra quando vuoi.`,
    setupFound: "Assetto trovato.",
    lapCounted: (count, target) => `Giro valido. ${capitalize(word(count))} di ${word(target)}.`,
  },
};
