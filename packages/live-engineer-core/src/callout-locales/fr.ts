import { capitalize, fillPart, gapLine, joinWords, present, sectorClearLine, spokenLapTime, uncapitalize } from "./shared";
import type { CalloutLocale } from "./types";

const ONES = ["zéro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize", "dix-sept", "dix-huit", "dix-neuf"] as const;
const TENS = ["", "", "vingt", "trente", "quarante", "cinquante", "soixante"] as const;
const DIGITS = ONES.slice(0, 10);

function words(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 999) return "";
  if (value < 20) return ONES[value]!;
  if (value < 70) {
    const unit = value % 10;
    const tens = TENS[Math.floor(value / 10)]!;
    return unit === 0 ? tens : unit === 1 ? `${tens} et un` : `${tens}-${ONES[unit]}`;
  }
  if (value < 80) return value === 71 ? "soixante et onze" : `soixante-${ONES[value - 60]}`;
  if (value < 100) return value === 80 ? "quatre-vingts" : `quatre-vingt-${ONES[value - 80]}`;
  const hundreds = Math.floor(value / 100);
  const remainder = value % 100;
  if (remainder === 0) return hundreds === 1 ? "cent" : `${ONES[hundreds]} cents`;
  return `${hundreds === 1 ? "cent" : `${ONES[hundreds]} cent`} ${words(remainder)}`;
}
const minutes = (count: number): string => count === 1 ? "une minute" : `${words(count)} minutes`;
const seconds = (count: number): string => count === 1 ? "une seconde" : `${words(count)} secondes`;
const lapWords = { words, minutes, digits: DIGITS, point: "virgule", flat: "pile" };
const rhythm = (scope: "class" | "overall"): string => `rythme ${scope === "class" ? "de la classe" : "général"}`;

const COUNT_WORDS = ["zéro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize", "dix-sept", "dix-huit", "dix-neuf", "vingt"];
const word = (count: number): string => COUNT_WORDS[count] ?? String(count);

export const fr: CalloutLocale = {
  integerWords: words,
  digitWords: DIGITS,
  scopeTitle: { class: "Classe", overall: "Général" },
  delta: {
    underTenth: "moins d'un dixième",
    oneTenth: "un dixième",
    half: "une demi-seconde",
    tenths: (count) => `${ONES[count]} dixièmes`,
    oneSecond: "une seconde",
    seconds: (whole, fraction) => fraction ? `${words(whole)} virgule ${DIGITS[fraction]} secondes` : `${words(whole)} secondes`,
    fallback: (seconds) => `${seconds} secondes`,
  },
  laps: { lessThanOne: "moins d'un tour", about: (count) => count === 1 ? "environ un tour" : `environ ${words(count)} tours` },
  gapTime: (m, s) => s === 0 ? minutes(m) : `${minutes(m)} ${seconds(s)}`,
  lapTime: {
    spoken: (m, s, t) => spokenLapTime(lapWords, m, s, t),
    variants: (spoken) => [`Temps au tour, ${spoken}.`, `Ton tour, ${spoken}.`, `Celui-ci, ${spoken}.`],
  },
  pace: {
    fastest: {
      class: ["Le plus rapide de la classe.", "Tu es le plus rapide de la classe.", "Meilleur de la classe."],
      overall: ["Le plus rapide au général.", "Tu es le plus rapide au général.", "Meilleur au général."],
    },
    setting: ["Tu imposes le rythme de la course.", "Tu mènes le rythme.", "Le rythme de course, c'est toi."],
    within: (delta, scope) => [`Tu es à ${delta} du ${rhythm(scope)}.`, `${capitalize(delta)} du ${rhythm(scope)}.`, `Tu as ${delta} de retard sur le ${rhythm(scope)}.`],
    off: (delta, scope) => [`Ton tour était ${delta} plus lent que le ${rhythm(scope)}.`, `${capitalize(delta)} plus lent que le ${rhythm(scope)} sur ce tour.`, `Ce tour était ${delta} plus lent que le ${rhythm(scope)}.`],
    outlier: (delta, scope) => [`Ce tour était ${delta} plus lent que le ${rhythm(scope)}.`, `Ton tour était ${delta} plus lent que le ${rhythm(scope)}.`, `${capitalize(delta)} plus lent que le ${rhythm(scope)} sur ce tour.`],
  },
  opponentLap: {
    same: ["Même rythme que l'adversaire au dernier tour.", "Tu as égalé l'adversaire au dernier tour."],
    opponentFaster: (spoken) => [`L'adversaire a été plus rapide de ${spoken} au dernier tour.`, `L'adversaire était plus rapide de ${spoken} au dernier tour.`, `Il était plus rapide de ${spoken} au dernier tour.`],
    youFaster: (spoken) => [`Tu as été plus rapide de ${spoken} au dernier tour.`, `Tu étais plus rapide de ${spoken} au dernier tour.`, `Tu lui as pris ${spoken} au dernier tour.`],
  },
  radioCheck: "Essai radio.",
  greeting: ["Salut, c'est ton ingénieur. Je reste en radio avec toi. On va rouler.", "La radio est ouverte, je te reçois. On va faire une belle course."],
  engineerQuestion: {
    checking: ["Je vérifie.", "Laisse-moi vérifier.", "Attends, je regarde."],
    failures: {
      "no-live-session": "Je n’ai pas de données en direct pour l’instant.",
      "missing-provider": "Il me faut d’abord un modèle d’IA. Choisis-en un dans les paramètres.",
      "provider-failed": "Désolé, je n’ai pas pu avoir de réponse. Redemande-moi.",
      timeout: "Ça a pris trop de temps. Redemande-moi.",
      cancelled: "OK, laisse tomber.",
      "session-changed": "La session a changé. Redemande-moi.",
    },
  },
  previewLines: {
    "tires-cold": "Les pneus sont froids.",
    "tires-optimal": "Les pneus sont optimaux.",
    "pit-this-lap": "Box ce tour.",
    "pit-pit-pit": "Box, box, box.",
  },
  spotter: {
    clear: "Libre.",
    "car-left": "Voiture à gauche.",
    "car-right": "Voiture à droite.",
    "still-there": "Toujours là.",
    "three-wide-left": "Trois de front, à gauche.",
    "three-wide-right": "Trois de front, à droite.",
    "clear-left": "Gauche libre.",
    "clear-right": "Droite libre.",
  },
  compose: { joiners: [" ", ", et ", "; "], lowercaseStart: /^\p{Lu}\p{Ll}+/u },
  position: (value) => `P ${words(value)}`,
  encouragement: {
    personalBest: ["Record personnel !", "Nouveau meilleur tour, superbe pilotage !", "Brillant, le plus rapide jusqu'ici !"],
    fasterPrefix: ["Bien, c'est plus rapide.", "Bon, tour plus rapide.", "Continue d'attaquer, c'est plus rapide."],
    fasterSuffix: ["C'est plus rapide.", "Bon boulot, continue d'attaquer.", "Mieux, continue comme ça."],
  },
  fixed: {
    "pre-lights": ["Prépare-toi pour le départ.", "Procédure de départ, reste concentré.", "Bientôt le départ. Prépare-toi."],
    "green-flag": ["Drapeau vert.", "On est au vert.", "Vert, vert, vert."],
    "lap-completed": ["Tour terminé.", "Tour bouclé.", "Voilà le tour."],
    "lap-invalidated": ["Tour invalidé.", "Ce tour ne comptera pas.", "Tour annulé."],
    "track-cut": ["Limites de piste. Reste propre.", "Tu as coupé là. Garde des tours propres.", "Tu étais hors piste. Reste entre les lignes."],
    "opponent-lap-completed": ["Un adversaire a terminé un tour.", "Un adversaire vient de passer la ligne."],
    "multiclass-traffic": ["Trafic multiclasse devant.", "Trafic devant, autre classe.", "Attention, trafic multiclasse devant."],
    "heavy-traffic-ahead": ["Trafic dense devant.", "Le trafic s'accumule devant.", "Attention, trafic dense devant."],
    "penalty-issued": ["Pénalité infligée.", "Tu as pris une pénalité.", "On a une pénalité."],
    "strategy-pending": ["On surveille la voiture et on prépare une stratégie.", "Roule vite, je te préviens dès qu'on a une stratégie.", "Concentre-toi sur la conduite, je te dirai si la stratégie change."],
    "flag-change": ["Drapeau changé.", "Changement de drapeau."],
    "pit-this-lap": ["Box ce tour.", "Rentre au stand ce tour."],
    "pit-pit-pit": ["Box, box, box."],
    "tyres-cold": ["Les pneus sont froids.", "Les pneus sont encore froids.", "Pneus froids, mets de la chaleur dedans."],
    "tyres-hot": ["Les pneus sont chauds.", "Les pneus chauffent.", "Attention, les pneus sont chauds."],
    "tyres-cooking": ["Les pneus surchauffent.", "Les pneus sont en train de cuire.", "Tu surchauffes les pneus."],
    "water-temperature-hot": ["La température d'eau est élevée.", "Température d'eau haute.", "Surveille la température d'eau, elle est haute."],
    "water-temperature-clear": ["La température d'eau est bonne.", "La température d'eau est redevenue normale."],
    "rain-changed": ["Les conditions de pluie ont changé.", "La pluie change.", "La pluie a évolué."],
    "session-ended": ["Session terminée.", "C'est la fin de la session.", "La session est finie."],
    "race-finished-p1": [
      "Allez ! P un, tu l'as gagnée !",
      "C'est la victoire ! P un, pilotage brillant !",
      "Oui ! P un ! Quelle course !",
      "Vainqueur ! P un, absolument énorme.",
      "Tu l'as fait, P un ! Salue le public.",
      "Drapeau à damier et la victoire est à toi. P un !",
      "Victoire en course ! Fantastique, bravo.",
      "P un, P un ! Pilotage parfait.",
    ],
    "race-finished-p2": [
      "P deux, belle course. Deuxième place.",
      "Drapeau à damier, P deux. Beau résultat.",
      "P deux sur la ligne. Bon boulot.",
      "Deuxième place, P deux. De bons points aujourd'hui.",
      "P deux, c'était proche. Belle performance.",
      "C'est P deux. Bonne course, bien piloté.",
      "P deux, sur le podium. Beau travail.",
    ],
    "race-finished-p3": [
      "P trois, c'est un podium ! Bravo.",
      "Podium ! P trois au drapeau.",
      "P trois, sur le podium. Beau travail.",
      "Troisième place, P trois. Belle bagarre.",
      "P trois, on prend ce podium.",
      "C'est P trois, un podium. Excellent boulot.",
      "P trois sur la ligne. Du champagne pour toi.",
    ],
    "driver-changed": ["Un adversaire a changé de pilote.", "Relais de pilote chez un adversaire."],
    "push-now": ["Derniers tours. Le carburant est bon. Attaque maintenant.", "Carburant bon. Attaque maintenant.", "Carburant OK, il est temps d'attaquer."],
    "drs-open": ["Le DRS est ouvert.", "DRS ouvert."],
    "drs-closed": ["Le DRS est fermé.", "DRS fermé."],
  },
  positionChange: {
    unknown: ["Position changée.", "Changement de position."],
    current: (position) => [`${position}.`, `Tu es ${position} maintenant.`, `Maintenant ${position}.`],
    gainedOne: (position) => [`Beau dépassement, ${position}. Maintenant, creuse l'écart.`, `Bon dépassement, tu passes ${position}. Construis un écart.`, `Belle manœuvre, ${position}. Prends de l'avance sur lui.`, `Beau dépassement, ${position}. Continue d'attaquer.`, `Bonne manœuvre, tu montes ${position}. Continue d'attaquer.`],
    gainedMany: (position, count) => [`${capitalize(count)} places gagnées, ${position}. Super boulot, creuse l'écart.`, `Tu gagnes ${count} places, ${position}. Beau pilotage, éloigne-toi.`, `${position}, ${count} places de gagnées. Brillant, essaie de creuser l'écart.`],
    lost: (position, places, count) => [places === 1 ? `Une place perdue, ${position}.` : `${capitalize(count)} places perdues, ${position}.`, `Retour en ${position}.`, `${position}, tu recules de ${count}.`],
  },
  finalLap: (counted) => present("Dernier tour.", "Dernier tour, ramène-la à la maison.", counted ? `Dernier tour, tour ${counted.lap} sur ${counted.total}.` : "C'est le dernier tour."),
  raceTime: (count) => {
    const phrase = minutes(count);
    return [`Encore ${phrase}.`, `${capitalize(phrase)} avant la fin.`, `Il reste ${phrase}.`];
  },
  fuel: {
    low: { generic: ["Carburant bas.", "Le carburant baisse.", "Carburant bas, surveille-le."], withLaps: (laps) => [`Carburant bas, il reste ${laps}.`, `Le carburant baisse, il reste ${laps}.`] },
    critical: { generic: ["Le carburant est critique.", "Carburant critique.", "Le carburant est critique."], withLaps: (laps) => [`Carburant critique, il reste ${laps}.`, `Le carburant est critique, il reste ${laps}.`] },
    save: ["Économise l'essence, sinon on ne finit pas la course.", "Tu dois économiser l'essence pour voir l'arrivée.", "On est un peu justes en essence. Lève et laisse rouler."],
    box: (shortfall) => shortfall
      ? [`Il nous manque ${shortfall} d'essence. Box ce tour.`, `L'essence ne suffira pas, il nous manque ${shortfall}. Box pour ravitailler.`]
      : ["L'essence ne tiendra pas jusqu'à l'arrivée. Box ce tour.", "On n'a pas assez d'essence pour finir. Box pour ravitailler."],
    toFinish: (spare) => present(spare ? `Tu as assez de carburant pour finir, avec ${spare} de marge.` : undefined, "Tu as maintenant assez de carburant pour finir à cette consommation.", "Le carburant est bon jusqu'à l'arrivée."),
  },
  tires: {
    wheels: { frontLeft: "avant gauche", frontRight: "avant droit", rearLeft: "arrière gauche", rearRight: "arrière droit" },
    cliff: {
      one: (wheel) => [`Le pneu ${wheel} est à la limite. Box ce tour.`, `Le pneu ${wheel} est usé. Box pour les pneus.`],
      many: ["Tes pneus sont à la limite. Box ce tour.", "Les pneus sont usés. Box pour les pneus."],
    },
    dead: {
      one: (wheel) => [`Le pneu ${wheel} est mort. Box maintenant.`, `Le pneu ${wheel} est fichu. Box, box.`],
      many: ["Les pneus sont morts. Box maintenant.", "Tes pneus sont fichus. Box, box."],
    },
  },
  plan: {
    leads: {
      "replacement-plan-created": ["Nouveau plan créé.", "On a construit un nouveau plan.", "Nouvelle stratégie prête."],
      "plan-switched": ["Nouveau plan en place.", "On passe au nouveau plan.", "Le nouveau plan est actif."],
      "auto-plan-ready": ["On a maintenant une stratégie.", "La stratégie est prête.", "On a défini une stratégie."],
    },
    summary: (stops, nextStopLap) => {
      if (stops === 0) return "Plus d'arrêt, roule jusqu'à l'arrivée.";
      const count = stops === 1 ? "Un arrêt" : `${capitalize(words(stops))} arrêts`;
      return `${count}${nextStopLap !== undefined ? `, rentre au stand au tour ${words(nextStopLap)}` : ""}.`;
    },
  },
  raceFinished: {
    generic: ["Drapeau à damier, c'est la fin de la course.", "Voilà le drapeau, course terminée.", "Course terminée, ramène-la à la maison.", "Drapeau à damier, belle performance."],
    withPosition: (position) => [`Drapeau à damier. Tu termines ${position}.`, `Voilà le drapeau, ${position}.`, `Course terminée, tu es ${position}. Belle performance.`, `${position} sur la ligne. On y retournera la prochaine fois.`, `Drapeau à damier, ${position}. Ramène-la à la maison.`],
  },
  gapRate: {
    gaining: (rate, gap) => gap ? `Tu reprends ${rate} à la voiture de devant, écart ${gap}.` : `Tu reprends ${rate} à la voiture de devant.`,
    losing: (rate, gap) => gap ? `Tu perds ${rate} sur la voiture de devant, écart ${gap}.` : `Tu perds ${rate} sur la voiture de devant.`,
  },
  gapRepeat: (gap) => `Maintenant ${gap} d'écart.`,
  gapNamed: {
    closingAhead: "Tu reviens sur {name}, écart de {gap}.",
    growingAhead: "{name} devant s'échappe, écart de {gap}.",
    closingBehind: "{name} derrière se rapproche, écart de {gap}.",
    growingBehind: "Tu t'échappes, {gap} sur {name}.",
    gaining: "Tu reprends {rate} sur {name}, écart de {gap}.",
    losing: "Tu perds {rate} sur {name}, écart de {gap}.",
    nowAhead: "{name} devant, {gap}.",
    nowBehind: "{name} derrière, {gap}.",
    carNumbered: "voiture {number}",
  },
  gaps: {
    "gap-ahead-closing": gapLine("Tu reviens sur la voiture devant, à {gap}.", "Tu réduis l'écart avec la voiture devant.", "Tu reviens sur la voiture devant."),
    "gap-ahead-growing": gapLine("La voiture devant s'échappe, elle est à {gap}.", "La voiture devant s'échappe.", "La voiture devant prend le large."),
    "gap-behind-closing": gapLine("La voiture derrière se rapproche, à {gap}.", "La voiture derrière se rapproche.", "Voiture derrière en approche."),
    "gap-behind-growing": gapLine("Tu creuses l'écart, {gap} sur la voiture derrière.", "Tu creuses l'écart sur la voiture derrière.", "La voiture derrière décroche."),
    "gap-behind-still-closing": gapLine("Il continue de revenir sur toi, à {gap}.", "Il continue de revenir sur toi.", "Il continue de se rapprocher."),
    "gap-behind-still-closing-explicit": gapLine("La voiture derrière continue de se rapprocher, à {gap}.", "La voiture derrière continue de se rapprocher.", "La voiture derrière continue de se rapprocher."),
    "gap-ahead-still-closing": gapLine("Tu continues de le rattraper, à {gap}.", "Tu continues de le rattraper.", "Tu continues de le serrer de près."),
    "gap-ahead-still-closing-explicit": gapLine("Tu continues de revenir sur la voiture devant, à {gap}.", "Tu continues de revenir sur la voiture devant.", "Tu continues de revenir sur la voiture devant."),
    "gap-behind-still-growing": gapLine("Tu continues de t'échapper, à {gap}.", "Tu continues de t'échapper.", "Tu continues de le lâcher."),
    "gap-behind-still-growing-explicit": gapLine("Tu continues de t'éloigner de la voiture derrière, à {gap}.", "Tu continues de t'éloigner de la voiture derrière.", "Tu continues de t'éloigner de la voiture derrière."),
    "gap-ahead-still-growing": gapLine("Il continue de s'échapper, à {gap}.", "Il continue de s'échapper.", "Il continue de prendre le large."),
    "gap-ahead-still-growing-explicit": gapLine("La voiture devant continue de s'échapper, à {gap}.", "La voiture devant continue de s'échapper.", "La voiture devant continue de s'échapper."),
    "gap-ahead-reversed-growing": gapLine("Tu le perds maintenant, à {gap}.", "Tu le perds maintenant.", "Il s'éloigne de toi maintenant."),
    "gap-ahead-reversed-growing-explicit": gapLine("La voiture devant s'échappe de nouveau, à {gap}.", "La voiture devant s'échappe de nouveau.", "La voiture devant s'échappe de nouveau."),
    "gap-ahead-reversed-closing": gapLine("Tu le rattrapes de nouveau, à {gap}.", "Tu le rattrapes de nouveau.", "Tu reviens sur lui."),
    "gap-ahead-reversed-closing-explicit": gapLine("Tu rattrapes de nouveau la voiture devant, à {gap}.", "Tu rattrapes de nouveau la voiture devant.", "Tu rattrapes de nouveau la voiture devant."),
    "gap-behind-reversed-growing": gapLine("Tu t'éloignes de lui maintenant, à {gap}.", "Tu t'éloignes de lui maintenant.", "Tu le lâches maintenant."),
    "gap-behind-reversed-growing-explicit": gapLine("Tu t'éloignes maintenant de la voiture derrière, à {gap}.", "Tu t'éloignes maintenant de la voiture derrière.", "Tu t'éloignes maintenant de la voiture derrière."),
    "gap-behind-reversed-closing": gapLine("Il revient sur toi, à {gap}.", "Il revient sur toi.", "Il se rapproche de nouveau."),
    "gap-behind-reversed-closing-explicit": gapLine("La voiture derrière revient sur toi, à {gap}.", "La voiture derrière revient sur toi.", "La voiture derrière revient sur toi."),
  },
  nextCarGap: (gap) => `Écart avec la voiture devant : ${gap}.`,
  battleAhead: (threeCars, gap) => {
    const lead = threeCars ? "Les trois voitures devant se battent" : "Les deux voitures devant se disputent la place";
    return present(gap ? `${lead}, à ${gap} devant toi. Va les chercher.` : undefined, `${lead}. Va les chercher.`);
  },
  lapPaceNeighbour: (side, faster, delta, estimated) =>
    [`La voiture ${side === "ahead" ? "devant" : "derrière"} a été ${estimated ? "environ " : ""}${delta} ${faster ? "plus rapide" : "plus lente"} sur ce tour.`],
  paceUpdate: (faster, delta) => faster
    ? [`Tu es ${delta} plus rapide qu'au tour précédent.`, `C'est ${delta} plus rapide que le tour précédent.`, `Tu gagnes ${delta} sur le tour précédent.`]
    : [`Tu es ${delta} plus lent qu'au tour précédent.`, `C'est ${delta} en dessous du rythme du tour précédent.`, `Tu perds ${delta} sur le tour précédent.`],
  multiclassBehind: ["Trafic multiclasse derrière.", "Trafic derrière, autre catégorie.", "Attention, trafic multiclasse derrière."],
  multiclassFasterBehind: ["Catégorie plus rapide derrière.", "Voiture plus rapide qui arrive derrière, autre catégorie.", "Attention, une catégorie plus rapide revient par derrière."],
  incidentLimit: (remaining, one) => one
    ? ["Un point d'incident restant avant la limite.", "Attention, plus qu'un point d'incident."]
    : [`${capitalize(remaining)} points d'incident restants avant la limite.`, `Attention, plus que ${remaining} points d'incident.`],
  standingsPenalty: {
    player: { time: (amount) => [`Tu as pris une pénalité de temps : ${amount}. Essaie de rouler propre.`], driveThrough: ["Tu as une pénalité de passage par les stands. Essaie de rouler propre."], generic: ["Tu as une pénalité. Essaie de rouler propre."] },
    ahead: { time: (amount) => [`Pénalité de temps pour la voiture devant : ${amount}.`], driveThrough: ["La voiture devant a un drive-through."], generic: ["La voiture devant a une pénalité."] },
    behind: { time: (amount) => [`Pénalité de temps pour la voiture derrière : ${amount}.`], driveThrough: ["La voiture derrière a un drive-through."], generic: ["La voiture derrière a une pénalité."] },
  },
  paceLineup: {
    single: (row) => [`Place-toi au rang ${row}.`],
    left: (row) => [`Place-toi au rang ${row}, file de gauche.`, `Rang ${row}, à gauche.`],
    right: (row) => [`Place-toi au rang ${row}, file de droite.`, `Rang ${row}, à droite.`],
  },
  gapRisk: {
    medium: "Risque orange.",
    high: "Risque rouge.",
  },
  riskyDriver: {
    named: (name, ahead, level) => level === "high"
      ? [`Risque rouge, ${name} ${ahead ? "devant" : "derrière"}.`]
      : [`Risque orange, ${name} ${ahead ? "devant" : "derrière"}.`],
    numbered: (number, ahead, level) => level === "high"
      ? [`Risque rouge, voiture ${number} ${ahead ? "devant" : "derrière"}.`]
      : [`Risque orange, voiture ${number} ${ahead ? "devant" : "derrière"}.`],
    unnamed: {
      medium: { ahead: "Risque orange devant.", behind: "Risque orange derrière." },
      high: { ahead: "Risque rouge devant.", behind: "Risque rouge derrière." },
    },
  },
  hazards: {
    caution: { ahead: "Attention devant", left: "Attention à gauche", centre: "Attention au milieu", right: "Attention à droite" },
    metres: { 50: "cinquante mètres", 100: "cent mètres", 200: "deux cents mètres", 300: "trois cents mètres", 400: "quatre cents mètres", 500: "cinq cents mètres" },
    blocked: "Piste bloquée devant. Ralentis.",
    gap: { left: "Voiture arrêtée devant. Passage à gauche.", centre: "Voiture arrêtée devant. Passage au milieu.", right: "Voiture arrêtée devant. Passage à droite." },
    manyGap: { left: "Voitures arrêtées devant. Passage à gauche.", centre: "Voitures arrêtées devant. Passage au milieu.", right: "Voitures arrêtées devant. Passage à droite." },
  },
  incident: {
    crash: "Incident devant.",
    pileup: "Incident multiple devant.",
    trackBlocked: "Piste bloquée.",
    offTrack: "Voitures hors piste.",
    gap: { left: "Passage à gauche.", centre: "Passage au milieu.", right: "Passage à droite." },
  },
  flags: {
    black: ["Drapeau noir. Drapeau noir."],
    blue: ["Drapeau bleu."],
    green: ["Drapeau vert.", "On est au vert."],
    yellow: ["Drapeau jaune."],
    red: ["Drapeau rouge."],
    white: ["Drapeau blanc."],
    checkered: ["Drapeau à damier."],
    penalty: ["Drapeau de pénalité affiché.", "Drapeau de pénalité."],
    black_white: ["Drapeau noir et blanc. C'est un avertissement, reste propre.", "Drapeau noir et blanc, tu es averti. Attention aux limites de piste.", "Drapeau d'avertissement, noir et blanc. Nettoie ta conduite."],
    red_yellow_stripes: ["Piste glissante devant, drapeau rouge et jaune.", "Drapeau rouge et jaune, la surface est glissante.", "Attention, surface glissante devant."],
    slow_down: ["Pénalité slow down. Rends le temps.", "Ralentis, tu as une pénalité à purger."],
    debris: ["Débris sur la piste.", "Drapeau débris, attention à la piste."],
    mechanical: ["Drapeau mécanique. Rentre au stand ce tour pour réparer."],
    none: ["Fin des drapeaux.", "La piste est dégagée.", "Plus de drapeaux."],
  },
  flagSectorLine: (line, sectors) => sectors.length === 1
    ? `${line} dans le secteur ${sectors[0]}.`
    : `${line} dans les secteurs ${joinWords(sectors, "et")}.`,
  flagSectorClearLine: (cleared, remaining) => sectorClearLine({
    one: "Secteur {cleared} dégagé.",
    many: "Secteurs {cleared} dégagés.",
    oneOne: "Secteur {cleared} dégagé, secteur {remaining} toujours jaune.",
    oneMany: "Secteur {cleared} dégagé, secteurs {remaining} toujours jaunes.",
    manyOne: "Secteurs {cleared} dégagés, secteur {remaining} toujours jaune.",
    manyMany: "Secteurs {cleared} dégagés, secteurs {remaining} toujours jaunes.",
  }, cleared, remaining, "et"),
  flagFollowUp: (line) => `Maintenant ${uncapitalize(line)}`,
  damage: {
    bodyworkParts: { "front-bodywork": "l'avant", "rear-bodywork": "l'arrière", "left-bodywork": "le côté gauche", "right-bodywork": "le côté droit", bodywork: "la carrosserie" },
    grouped: {
      1: (parts) => `Dégâts légers : ${joinWords(parts, "et")}. Continue.`,
      2: (parts) => `Gros dégâts : ${joinWords(parts, "et")}.`,
      3: (parts) => `Dégâts critiques : ${joinWords(parts, "et")}. Rentre au stand pour réparer.`,
    },
    allOver: { 1: "Dégâts légers sur toute la voiture. Continue.", 2: "Gros dégâts sur toute la voiture.", 3: "Dégâts critiques sur toute la voiture." },
    groupedCritical: (parts) => `Dégâts critiques : ${joinWords(parts, "et")}.`,
    critical: fillPart(["Gros dégâts : {part}.", "Ça va mal : {part}. Vas-y doucement.", "Sérieux dégâts : {part}. Ramène la voiture."]),
    heavyStop: fillPart(["{Part} est en très mauvais état. Box pour réparer.", "{Part} est dans un sale état. On doit rentrer au stand.", "{Part} ne tiendra pas comme ça. Box pour réparer."]),
    parts: {
      "left side of the front wing": "la partie gauche de l'aileron avant",
      "right side of the front wing": "la partie droite de l'aileron avant",
      "rear wing": "l'aileron arrière",
      floor: "le fond plat",
      diffuser: "le diffuseur",
      sidepod: "le ponton",
      engine: "le moteur",
      gearbox: "la boîte de vitesses",
      "front-left tyre": "le pneu avant gauche",
      "front-left brake": "le frein avant gauche",
      "front-right tyre": "le pneu avant droit",
      "front-right brake": "le frein avant droit",
      "rear-left tyre": "le pneu arrière gauche",
      "rear-left brake": "le frein arrière gauche",
      "rear-right tyre": "le pneu arrière droit",
      "rear-right brake": "le frein arrière droit",
      "front-left suspension": "la suspension avant gauche",
      "front-right suspension": "la suspension avant droite",
      "rear-left suspension": "la suspension arrière gauche",
      "rear-right suspension": "la suspension arrière droite",
      aero: "l'aéro",
    },
    stage: {
      1: fillPart(["{Part} a pris un petit coup, on peut continuer.", "{Part} a un petit dégât, rien de grave.", "{Part} a pris un choc léger. Pas d'inquiétude.", "{Part} a un peu souffert, continue."]),
      2: fillPart(["{Part} a l'air en mauvais état.", "{Part} a pris un gros coup.", "{Part} est en piteux état, ménage-le.", "{Part} ne tient plus très bien, on perd en performance."]),
      3: fillPart(["{Part} est en très mauvais état. Box pour réparer.", "{Part} est dans un sale état. On doit rentrer au stand.", "{Part} a pris des dégâts critiques. Box, box.", "{Part} ne tiendra pas comme ça. Box pour réparer."]),
    },
    lines: {
      "drs-fault": ["On a un défaut de DRS.", "Défaut de DRS signalé."],
      "ers-fault": ["On a un défaut d'ERS.", "Défaut d'ERS signalé."],
      "engine-blown": ["Le moteur a cassé.", "Casse moteur, il a explosé."],
      "engine-seized": ["Le moteur est grippé.", "Moteur grippé, gare la voiture en sécurité."],
      "front-bodywork": ["Quelques bosses à l'avant, on peut continuer.", "Léger dommage à l'avant, rien de grave."],
      "rear-bodywork": ["Quelques bosses à l'arrière, on peut continuer.", "Léger dommage à l'arrière, rien de grave."],
      "left-bodywork": ["Quelques bosses à gauche, on peut continuer.", "Léger dommage à gauche, rien de grave."],
      "right-bodywork": ["Quelques bosses à droite, on peut continuer.", "Léger dommage à droite, rien de grave."],
      bodywork: ["Quelques bosses sur la voiture, on peut continuer.", "Léger dommage sur la voiture, rien de grave."],
      "coolant-warning": ["La température du liquide de refroidissement est élevée, surveille-la.", "Le liquide de refroidissement chauffe."],
      "fuel-pressure-warning": ["On a une basse pression d'essence.", "Alerte : pression d'essence basse."],
      "oil-pressure-warning": ["On a une basse pression d'huile.", "Alerte : pression d'huile basse."],
      "engine-stalled": ["Tu as calé le moteur.", "Moteur calé, essaie de le relancer."],
      "oil-temperature-warning": ["La température d'huile est élevée, surveille-la.", "L'huile chauffe."],
      "required-repairs": ["Tu as des réparations obligatoires à effectuer.", "Réparations obligatoires en attente."],
      "optional-repairs": ["On a des dégâts, mais aucune réparation obligatoire.", "La voiture est abîmée, mais les réparations sont facultatives."],
      "front-left-tyre-flat": ["Le pneu avant gauche est crevé. Box ce tour.", "Crevaison avant gauche. Box ce tour."],
      "front-left-wheel-detached": ["La roue avant gauche s'est détachée. Box ce tour.", "Roue avant gauche perdue. Box ce tour."],
      "front-right-tyre-flat": ["Le pneu avant droit est crevé. Box ce tour.", "Crevaison avant droite. Box ce tour."],
      "front-right-wheel-detached": ["La roue avant droite s'est détachée. Box ce tour.", "Roue avant droite perdue. Box ce tour."],
      "rear-left-tyre-flat": ["Le pneu arrière gauche est crevé. Box ce tour.", "Crevaison arrière gauche. Box ce tour."],
      "rear-left-wheel-detached": ["La roue arrière gauche s'est détachée. Box ce tour.", "Roue arrière gauche perdue. Box ce tour."],
      "rear-right-tyre-flat": ["Le pneu arrière droit est crevé. Box ce tour.", "Crevaison arrière droite. Box ce tour."],
      "rear-right-wheel-detached": ["La roue arrière droite s'est détachée. Box ce tour.", "Roue arrière droite perdue. Box ce tour."],
    },
  },
  experiment: {
    version: (label) => {
      const number = /^v(\d+)$/i.exec(label)?.[1];
      return number === undefined ? `${label}.` : `Version ${number}.`;
    },
    cleanLaps: (count) => `${capitalize(word(count))} tours propres.`,
    rejected: {
      "track-limits": "Celui-là ne compte pas. Limites de piste.",
      "car-reset": "Celui-là ne compte pas. La voiture a été replacée.",
      "incomplete": "Celui-là ne compte pas. Tour incomplet.",
      "game-invalid": "Celui-là ne compte pas. Le jeu l'a invalidé.",
      "pit-lap": "Celui-là ne compte pas. Tour des stands.",
      "session-type": "Celui-là ne compte pas. Mauvais type de session.",
      "unknown": "Ce tour ne compte pas.",
    },
    targetReached: (count) => `Ça fait ${word(count)}. Rentre quand tu veux.`,
    setupFound: "Réglage trouvé.",
    lapCounted: (count, target) => `Tour validé. ${capitalize(word(count))} sur ${word(target)}.`,
  },
};
