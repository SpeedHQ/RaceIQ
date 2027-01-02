import { capitalize, fillPart, gapLine, joinWords, present, sectorClearLine, spokenLapTime, uncapitalize } from "./shared";
import type { CalloutLocale } from "./types";

const ONES = ["cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "trece", "catorce", "quince", "dieciséis", "diecisiete", "dieciocho", "diecinueve", "veinte", "veintiuno", "veintidós", "veintitrés", "veinticuatro", "veinticinco", "veintiséis", "veintisiete", "veintiocho", "veintinueve"] as const;
const TENS = ["", "", "", "treinta", "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa"] as const;
const HUNDREDS = ["", "ciento", "doscientos", "trescientos", "cuatrocientos", "quinientos", "seiscientos", "setecientos", "ochocientos", "novecientos"] as const;
const DIGITS = ONES.slice(0, 10);

function words(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 999) return "";
  if (value < 30) return ONES[value]!;
  if (value < 100) return value % 10 ? `${TENS[Math.floor(value / 10)]} y ${ONES[value % 10]}` : TENS[value / 10]!;
  if (value === 100) return "cien";
  const remainder = value % 100;
  return `${HUNDREDS[Math.floor(value / 100)]}${remainder ? ` ${words(remainder)}` : ""}`;
}
const masculine = (spoken: string): string => spoken.replace(/veintiuno$/, "veintiún").replace(/\buno$/, "un");
const feminine = (spoken: string): string => spoken.replace(/uno$/, "una").replace(/entos\b/g, "entas");
const minutes = (count: number): string => `${masculine(words(count))} minuto${count === 1 ? "" : "s"}`;
const seconds = (count: number): string => count === 1 ? "un segundo" : `${words(count)} segundos`;
const lapWords = { words, minutes, digits: DIGITS, point: "coma", flat: "justos" };
const rhythm = (scope: "class" | "overall"): string => `ritmo ${scope === "class" ? "de la clase" : "general"}`;

const COUNT_WORDS = ["cero", "una", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "trece", "catorce", "quince", "dieciséis", "diecisiete", "dieciocho", "diecinueve", "veinte"];
const word = (count: number): string => COUNT_WORDS[count] ?? String(count);

export const es: CalloutLocale = {
  integerWords: words,
  digitWords: DIGITS,
  scopeTitle: { class: "Clase", overall: "General" },
  delta: {
    underTenth: "menos de una décima",
    oneTenth: "una décima",
    half: "medio segundo",
    tenths: (count) => `${ONES[count]} décimas`,
    oneSecond: "un segundo",
    seconds: (whole, fraction) => fraction ? `${words(whole)} coma ${DIGITS[fraction]} segundos` : `${masculine(words(whole))} segundos`,
    fallback: (seconds) => `${seconds} segundos`,
  },
  laps: { lessThanOne: "menos de una vuelta", about: (count) => count === 1 ? "alrededor de una vuelta" : `aproximadamente ${feminine(words(count))} vueltas` },
  gapTime: (m, s) => s === 0 ? minutes(m) : `${minutes(m)} ${seconds(s)}`,
  lapTime: {
    spoken: (m, s, t) => spokenLapTime(lapWords, m, s, t),
    variants: (spoken) => [`Tiempo de vuelta, ${spoken}.`, `Tu vuelta ha sido ${spoken}.`, `Esa ha sido ${spoken}.`],
  },
  pace: {
    fastest: {
      class: ["El más rápido de la clase.", "Eres el más rápido de la clase.", "El mejor de la clase."],
      overall: ["El más rápido en general.", "Eres el más rápido en general.", "El mejor en general."],
    },
    setting: ["Estás marcando el ritmo de carrera.", "Estás marcando el ritmo.", "El ritmo de carrera es tuyo."],
    within: (delta, scope) => [`Estás a ${delta} del ${rhythm(scope)}.`, `${capitalize(delta)} del ${rhythm(scope)}.`, `Vas a ${delta} del ${rhythm(scope)}.`],
    off: (delta, scope) => [`Tu vuelta estuvo a ${delta} del ${rhythm(scope)}.`, `${capitalize(delta)} del ${rhythm(scope)} en esa vuelta.`, `Esa vuelta fue ${delta} más lenta que el ${rhythm(scope)}.`],
    outlier: (delta, scope) => [`Esa vuelta fue ${delta} más lenta que el ${rhythm(scope)}.`, `Tu vuelta estuvo a ${delta} del ${rhythm(scope)}.`, `${capitalize(delta)} del ${rhythm(scope)} en esa vuelta.`],
  },
  opponentLap: {
    same: ["Mismo ritmo que el rival en la última vuelta.", "Igualaste al rival en la última vuelta."],
    opponentFaster: (spoken) => [`El rival fue ${spoken} más rápido en la última vuelta.`, `El rival fue ${spoken} más veloz en la última vuelta.`, `Él fue ${spoken} más rápido en la última vuelta.`],
    youFaster: (spoken) => [`Fuiste ${spoken} más rápido en la última vuelta.`, `Fuiste ${spoken} más veloz en la última vuelta.`, `Le sacaste ${spoken} en la última vuelta.`],
  },
  radioCheck: "Prueba de radio.",
  greeting: ["Hola, soy tu ingeniero. Estaré en radio contigo. Vamos a correr.", "La radio está activa, te escucho. Vamos a tener una buena carrera."],
  engineerQuestion: {
    checking: ["Comprobando.", "Déjame ver.", "Un momento, lo compruebo."],
    failures: {
      "no-live-session": "Ahora mismo no tengo datos en vivo.",
      "missing-provider": "Primero necesito un modelo de IA. Elige uno en los ajustes.",
      "provider-failed": "Lo siento, no he conseguido una respuesta. Pregúntame otra vez.",
      timeout: "Ha tardado demasiado. Pregúntame otra vez.",
      cancelled: "Vale, olvídalo.",
      "session-changed": "Ha cambiado la sesión. Pregúntame otra vez.",
    },
  },
  previewLines: {
    "tires-cold": "Los neumáticos están fríos.",
    "tires-optimal": "Los neumáticos están en su punto óptimo.",
    "pit-this-lap": "Box esta vuelta.",
    "pit-pit-pit": "Box, box, box.",
  },
  spotter: {
    clear: "Libre.",
    "car-left": "Coche a la izquierda.",
    "car-right": "Coche a la derecha.",
    "still-there": "Sigue ahí.",
    "three-wide-left": "Tres en paralelo, izquierda.",
    "three-wide-right": "Tres en paralelo, derecha.",
    "clear-left": "Izquierda libre.",
    "clear-right": "Derecha libre.",
  },
  compose: { joiners: [" ", "; "], lowercaseStart: /^\p{Lu}\p{Ll}+/u },
  position: (value) => `P ${words(value)}`,
  encouragement: {
    personalBest: ["¡Mejor marca personal!", "¡Nueva mejor vuelta, gran conducción!", "¡Brillante, la más rápida hasta ahora!"],
    fasterPrefix: ["Bien, es más rápida.", "Bien, vuelta más rápida.", "Sigue apretando, es más rápida."],
    fasterSuffix: ["Es más rápida.", "Buen trabajo, sigue apretando.", "Mejor, sigue así."],
  },
  fixed: {
    "pre-lights": ["Prepárate para la salida.", "Procedimiento de salida, mantén la concentración.", "Casi es la hora. Prepárate."],
    "green-flag": ["Bandera verde.", "Estamos en verde.", "Verde, verde, verde."],
    "lap-completed": ["Vuelta completada.", "Vuelta terminada.", "Esa es la vuelta."],
    "lap-invalidated": ["Vuelta invalidada.", "Esa vuelta no cuenta.", "Vuelta anulada."],
    "track-cut": ["Límites de pista. Conduce limpio.", "Ahí has recortado. Mantén las vueltas limpias.", "Eso ha sido fuera de pista. No te salgas de las líneas."],
    "opponent-lap-completed": ["Un rival ha completado una vuelta.", "Un rival acaba de cruzar la línea."],
    "multiclass-traffic": ["Tráfico multiclase por delante.", "Tráfico por delante, otra clase.", "Atención, tráfico multiclase por delante."],
    "heavy-traffic-ahead": ["Tráfico intenso más adelante.", "Se está formando tráfico más adelante.", "Atención, tráfico intenso más adelante."],
    "penalty-issued": ["Penalización impuesta.", "Has recibido una penalización.", "Tenemos una penalización."],
    "strategy-pending": ["Vigilaremos el coche y prepararemos una estrategia.", "Tú conduce rápido, te aviso cuando tengamos estrategia.", "Concéntrate en conducir, te avisaré si la estrategia cambia."],
    "flag-change": ["Bandera cambiada.", "Cambio de bandera."],
    "pit-this-lap": ["Box esta vuelta.", "Entra a boxes esta vuelta."],
    "pit-pit-pit": ["Box, box, box."],
    "tyres-cold": ["Los neumáticos están fríos.", "Los neumáticos siguen fríos.", "Neumáticos fríos, mete algo de temperatura."],
    "tyres-hot": ["Los neumáticos están calientes.", "Los neumáticos van calientes.", "Cuidado, los neumáticos están calientes."],
    "tyres-cooking": ["Los neumáticos se sobrecalientan.", "Los neumáticos se están cocinando.", "Estás sobrecalentando los neumáticos."],
    "water-temperature-hot": ["La temperatura del agua es alta.", "Temperatura de agua alta.", "Vigila la temperatura del agua, está alta."],
    "water-temperature-clear": ["La temperatura del agua está bien.", "La temperatura del agua ha vuelto a la normalidad."],
    "rain-changed": ["Las condiciones de lluvia han cambiado.", "La lluvia está cambiando.", "La lluvia ha cambiado."],
    "session-ended": ["Sesión terminada.", "Esa es la sesión.", "La sesión ha terminado."],
    "race-finished-p1": [
      "¡Vamos! P uno, ¡la has ganado!",
      "¡Es la victoria! P uno, ¡conducción brillante!",
      "¡Sí! P uno, ¡qué carrera!",
      "¡Ganador! P uno, absolutamente enorme.",
      "¡Lo has conseguido, P uno! Saluda al público.",
      "Bandera a cuadros y la victoria es tuya. ¡P uno!",
      "¡Victoria en carrera! Trabajo fantástico ahí fuera.",
      "¡P uno, P uno! Conducción perfecta.",
    ],
    "race-finished-p2": [
      "P dos, gran carrera. Segundo puesto.",
      "Bandera a cuadros, P dos. Gran resultado.",
      "P dos en la meta. Buen trabajo.",
      "Segundo puesto, P dos. Buenos puntos hoy.",
      "P dos, tan cerca. Gran esfuerzo.",
      "Es P dos. Buena carrera, bien conducida.",
      "P dos, en el podio. Buen trabajo.",
    ],
    "race-finished-p3": [
      "P tres, ¡es podio! Bien hecho.",
      "¡Podio! P tres en la bandera.",
      "P tres, en el podio. Buen trabajo.",
      "Tercer puesto, P tres. Buena pelea.",
      "P tres, nos quedamos con ese podio.",
      "Es P tres, un podio. Gran trabajo.",
      "P tres en la meta. Champán para ti.",
    ],
    "driver-changed": ["Un rival ha cambiado de piloto.", "Cambio de piloto en un rival."],
    "push-now": ["Últimas vueltas. El combustible está bien. Ataca ya.", "Combustible bien. Ataca ya.", "Combustible correcto, es hora de atacar."],
    "drs-open": ["El DRS está abierto.", "DRS abierto."],
    "drs-closed": ["El DRS está cerrado.", "DRS cerrado."],
  },
  positionChange: {
    unknown: ["Posición cambiada.", "Cambio de posición."],
    current: (position) => [`${position}.`, `Ahora eres ${position}.`, `Ahora ${position}.`],
    gainedOne: (position) => [`Buen adelantamiento, ${position}. Ahora intenta abrir hueco.`, `Buen adelantamiento, subes a ${position}. Ahora abre distancia.`, `Gran maniobra, ${position}. Ahora saca ventaja.`, `Buen adelantamiento, ${position}. Sigue apretando.`, `Buena maniobra, subes a ${position}. Sigue apretando.`],
    gainedMany: (position, count) => [`${capitalize(feminine(count))} posiciones ganadas, ${position}. Gran trabajo, ahora abre distancia.`, `Subes ${count}, ${position}. Buena conducción, ahora escápate.`, `${position}, subes ${count}. Brillante, ahora intenta abrir hueco.`],
    lost: (position, places, count) => [places === 1 ? `Has perdido una posición, ${position}.` : `Has perdido ${feminine(count)} posiciones, ${position}.`, `Bajas a ${position}.`, `${position}, bajas ${count}.`],
  },
  finalLap: (counted) => present("Última vuelta.", "Última vuelta, tráelo a casa.", counted ? `Última vuelta, vuelta ${counted.lap} de ${counted.total}.` : "Esta es la última vuelta."),
  raceTime: (count) => {
    const phrase = minutes(count);
    return [`${capitalize(phrase)} para el final.`, `Todavía ${phrase}.`, `${capitalize(phrase)} por delante.`];
  },
  fuel: {
    low: { generic: ["El combustible está bajo.", "El combustible va bajando.", "Combustible bajo, vigílalo."], withLaps: (laps) => [`Combustible bajo, para ${laps}.`, `El combustible va bajando, para ${laps}.`] },
    critical: { generic: ["El combustible está crítico.", "Combustible crítico.", "El combustible está crítico."], withLaps: (laps) => [`Combustible crítico, para ${laps}.`, `El combustible está crítico, para ${laps}.`] },
    save: ["Ahorra combustible o no terminamos la carrera.", "Tienes que ahorrar combustible para llegar a meta.", "Vamos un poco justos de combustible. Levanta y deja rodar."],
    box: (shortfall) => shortfall
      ? [`Nos falta combustible para ${shortfall}. Box en esta vuelta.`, `No llegamos, nos falta combustible para ${shortfall}. Box para repostar.`]
      : ["El combustible no llega hasta el final. Box en esta vuelta.", "No tenemos combustible para terminar. Box para repostar."],
    toFinish: (spare) => present(spare ? `Tienes combustible suficiente para terminar, con ${spare} de margen.` : undefined, "Ya tienes combustible suficiente para terminar a este consumo.", "El combustible está bien hasta el final."),
  },
  tires: {
    wheels: { frontLeft: "delantero izquierdo", frontRight: "delantero derecho", rearLeft: "trasero izquierdo", rearRight: "trasero derecho" },
    cliff: {
      one: (wheel) => [`El neumático ${wheel} está al límite. Box en esta vuelta.`, `El neumático ${wheel} está gastado. Box para cambiar neumáticos.`],
      many: ["Tus neumáticos están al límite. Box en esta vuelta.", "Los neumáticos están gastados. Box para cambiarlos."],
    },
    dead: {
      one: (wheel) => [`El neumático ${wheel} está muerto. Box ya.`, `El neumático ${wheel} está acabado. Box, box.`],
      many: ["Los neumáticos están muertos. Box ya.", "Tus neumáticos están acabados. Box, box."],
    },
  },
  plan: {
    leads: {
      "replacement-plan-created": ["Nuevo plan creado.", "Hemos construido un nuevo plan.", "Nueva estrategia lista."],
      "plan-switched": ["Nuevo plan establecido.", "Cambiamos al nuevo plan.", "El nuevo plan está activo."],
      "auto-plan-ready": ["Ya tenemos una estrategia.", "La estrategia está lista.", "Hemos definido una estrategia."],
    },
    summary: (stops, nextStopLap) => {
      if (stops === 0) return "No hay más paradas, aguanta hasta el final.";
      const count = stops === 1 ? "Una parada" : `${capitalize(feminine(words(stops)))} paradas`;
      return `${count}${nextStopLap !== undefined ? `, entra a boxes en la vuelta ${words(nextStopLap)}` : ""}.`;
    },
  },
  raceFinished: {
    generic: ["Bandera a cuadros, esa es la carrera.", "Esa es la bandera, carrera terminada.", "Carrera terminada, tráelo a casa.", "Bandera a cuadros, buen esfuerzo ahí fuera."],
    withPosition: (position) => [`Bandera a cuadros. Terminas ${position}.`, `Esa es la bandera, ${position}.`, `Carrera terminada, eres ${position}. Buen esfuerzo.`, `${position} en la meta. La próxima vez repetimos.`, `Bandera a cuadros, ${position}. Tráelo a casa.`],
  },
  gapRate: {
    gaining: (rate, gap) => gap ? `Recortas ${rate} al de delante, está a ${gap}.` : `Recortas ${rate} al de delante.`,
    losing: (rate, gap) => gap ? `Pierdes ${rate} con el de delante, está a ${gap}.` : `Pierdes ${rate} con el de delante.`,
  },
  gapRepeat: (gap) => `Ahora ${gap} de diferencia.`,
  gapNamed: {
    closingAhead: "Te acercas a {name}, diferencia de {gap}.",
    growingAhead: "{name}, por delante, se escapa, diferencia de {gap}.",
    closingBehind: "{name}, por detrás, se acerca, diferencia de {gap}.",
    growingBehind: "Te estás escapando, {gap} sobre {name}.",
    gaining: "Recortas {rate} a {name}, diferencia de {gap}.",
    losing: "Pierdes {rate} con {name}, diferencia de {gap}.",
    nowAhead: "{name} delante, {gap}.",
    nowBehind: "{name} detrás, {gap}.",
    carNumbered: "coche {number}",
  },
  gaps: {
    "gap-ahead-closing": gapLine("Te acercas al coche de delante, a {gap}.", "Estás cerrando la distancia con el coche de delante.", "Te acercas al coche de delante."),
    "gap-ahead-growing": gapLine("El coche de delante se escapa, a {gap}.", "El coche de delante se escapa.", "El coche de delante se va."),
    "gap-behind-closing": gapLine("El coche de atrás se acerca, a {gap}.", "El coche de atrás se acerca.", "Coche de atrás acercándose."),
    "gap-behind-growing": gapLine("Te escapas, {gap} sobre el coche de atrás.", "Te escapas del coche de atrás.", "El coche de atrás se queda."),
    "gap-behind-still-closing": gapLine("Sigue acercándose, a {gap}.", "Sigue acercándose.", "Sigue recortándote."),
    "gap-behind-still-closing-explicit": gapLine("El coche de atrás sigue acercándose, a {gap}.", "El coche de atrás sigue acercándose.", "El coche de atrás sigue acercándose."),
    "gap-ahead-still-closing": gapLine("Sigues recortándole, a {gap}.", "Sigues recortándole.", "Sigues cerrando sobre él."),
    "gap-ahead-still-closing-explicit": gapLine("Sigues acercándote al coche de delante, a {gap}.", "Sigues acercándote al coche de delante.", "Sigues acercándote al coche de delante."),
    "gap-behind-still-growing": gapLine("Sigues escapándote de él, a {gap}.", "Sigues escapándote de él.", "Sigues dejándolo atrás."),
    "gap-behind-still-growing-explicit": gapLine("Sigues alejándote del coche de atrás, a {gap}.", "Sigues alejándote del coche de atrás.", "Sigues alejándote del coche de atrás."),
    "gap-ahead-still-growing": gapLine("Sigue escapándose, a {gap}.", "Sigue escapándose.", "Sigue abriendo hueco."),
    "gap-ahead-still-growing-explicit": gapLine("El coche de delante sigue escapándose, a {gap}.", "El coche de delante sigue escapándose.", "El coche de delante sigue escapándose."),
    "gap-ahead-reversed-growing": gapLine("Ahora lo estás perdiendo, a {gap}.", "Ahora lo estás perdiendo.", "Ahora se te escapa."),
    "gap-ahead-reversed-growing-explicit": gapLine("El coche de delante vuelve a escaparse, a {gap}.", "El coche de delante vuelve a escaparse.", "El coche de delante vuelve a escaparse."),
    "gap-ahead-reversed-closing": gapLine("Lo estás alcanzando otra vez, a {gap}.", "Lo estás alcanzando otra vez.", "Vuelves a engancharte a él."),
    "gap-ahead-reversed-closing-explicit": gapLine("Vuelves a alcanzar al coche de delante, a {gap}.", "Vuelves a alcanzar al coche de delante.", "Vuelves a alcanzar al coche de delante."),
    "gap-behind-reversed-growing": gapLine("Ahora te alejas de él, a {gap}.", "Ahora te alejas de él.", "Ahora lo dejas atrás."),
    "gap-behind-reversed-growing-explicit": gapLine("Ahora te alejas del coche de atrás, a {gap}.", "Ahora te alejas del coche de atrás.", "Ahora te alejas del coche de atrás."),
    "gap-behind-reversed-closing": gapLine("Vuelve a por ti, a {gap}.", "Vuelve a por ti.", "Se te acerca otra vez."),
    "gap-behind-reversed-closing-explicit": gapLine("El coche de atrás vuelve a por ti, a {gap}.", "El coche de atrás vuelve a por ti.", "El coche de atrás vuelve a por ti."),
  },
  nextCarGap: (gap) => `Hasta el coche de delante tienes ${gap}.`,
  battleAhead: (threeCars, gap) => {
    const lead = threeCars ? "Los tres coches de delante están peleando" : "Los dos coches de delante están luchando entre sí";
    return present(gap ? `${lead}, a ${gap} de ti. Ve a por ellos.` : undefined, `${lead}. Ve a por ellos.`);
  },
  lapPaceNeighbour: (side, faster, delta, estimated) =>
    [`El coche de ${side === "ahead" ? "delante" : "detrás"} fue ${estimated ? "aproximadamente " : ""}${delta} ${faster ? "más rápido" : "más lento"} esa vuelta.`],
  paceUpdate: (faster, delta) => faster
    ? [`Vas ${delta} más rápido que en la vuelta anterior.`, `Eso es ${delta} más rápido que la vuelta anterior.`, `Llevas ${delta} de ventaja sobre la vuelta anterior.`]
    : [`Vas ${delta} más lento que en la vuelta anterior.`, `Eso es ${delta} por debajo del ritmo de la vuelta anterior.`, `Llevas ${delta} de desventaja respecto a la vuelta anterior.`],
  multiclassBehind: ["Tráfico multiclase detrás.", "Tráfico detrás, de otra clase.", "Atención, tráfico multiclase detrás."],
  multiclassFasterBehind: ["Clase más rápida detrás.", "Se acerca un coche más rápido por detrás, de otra clase.", "Atento, una clase más rápida se acerca por detrás."],
  incidentLimit: (remaining, one) => one
    ? ["Un punto de incidente para llegar al límite.", "Cuidado, te queda un punto de incidente."]
    : [`${capitalize(remaining)} puntos de incidente para llegar al límite.`, `Cuidado, te quedan ${remaining} puntos de incidente.`],
  standingsPenalty: {
    player: { time: (amount) => [`Te ha caído una penalización de tiempo: ${amount}. Intenta pilotar limpio.`], driveThrough: ["Tienes una penalización de paso por boxes. Intenta pilotar limpio."], generic: ["Tienes una penalización. Intenta pilotar limpio."] },
    ahead: { time: (amount) => [`Penalización de tiempo para el coche de delante: ${amount}.`], driveThrough: ["El coche de delante tiene un drive-through."], generic: ["El coche de delante tiene una penalización."] },
    behind: { time: (amount) => [`Penalización de tiempo para el coche de detrás: ${amount}.`], driveThrough: ["El coche de detrás tiene un drive-through."], generic: ["El coche de detrás tiene una penalización."] },
  },
  paceLineup: {
    single: (row) => [`Colócate en la fila ${row}.`],
    left: (row) => [`Colócate en la fila ${row}, carril izquierdo.`, `Fila ${row}, a la izquierda.`],
    right: (row) => [`Colócate en la fila ${row}, carril derecho.`, `Fila ${row}, a la derecha.`],
  },
  gapRisk: {
    medium: "Riesgo naranja.",
    high: "Riesgo rojo.",
  },
  riskyDriver: {
    named: (name, ahead, level) => level === "high"
      ? [`Riesgo rojo, ${name} ${ahead ? "delante" : "detrás"}.`]
      : [`Riesgo naranja, ${name} ${ahead ? "delante" : "detrás"}.`],
    numbered: (number, ahead, level) => level === "high"
      ? [`Riesgo rojo, coche ${number} ${ahead ? "delante" : "detrás"}.`]
      : [`Riesgo naranja, coche ${number} ${ahead ? "delante" : "detrás"}.`],
    unnamed: {
      medium: { ahead: "Riesgo naranja delante.", behind: "Riesgo naranja detrás." },
      high: { ahead: "Riesgo rojo delante.", behind: "Riesgo rojo detrás." },
    },
  },
  hazards: {
    caution: { ahead: "Cuidado delante", left: "Cuidado izquierda", centre: "Cuidado en el centro", right: "Cuidado derecha" },
    metres: { 50: "cincuenta metros", 100: "cien metros", 200: "doscientos metros", 300: "trescientos metros", 400: "cuatrocientos metros", 500: "quinientos metros" },
    blocked: "Pista bloqueada delante. Frena.",
    gap: { left: "Coche parado delante. Hueco a la izquierda.", centre: "Coche parado delante. Hueco en el centro.", right: "Coche parado delante. Hueco a la derecha." },
    manyGap: { left: "Coches parados delante. Hueco a la izquierda.", centre: "Coches parados delante. Hueco en el centro.", right: "Coches parados delante. Hueco a la derecha." },
  },
  incident: {
    crash: "Incidente delante.",
    pileup: "Incidente múltiple delante.",
    trackBlocked: "Pista bloqueada.",
    offTrack: "Coches fuera de pista.",
    gap: { left: "Hueco a la izquierda.", centre: "Hueco en el centro.", right: "Hueco a la derecha." },
  },
  flags: {
    black: ["Bandera negra. Bandera negra."],
    blue: ["Bandera azul."],
    green: ["Bandera verde.", "Estamos en verde."],
    yellow: ["Bandera amarilla."],
    red: ["Bandera roja."],
    white: ["Bandera blanca."],
    checkered: ["Bandera a cuadros."],
    penalty: ["Bandera de penalización mostrada.", "Bandera de penalización."],
    black_white: ["Bandera blanca y negra. Es una advertencia, conduce limpio.", "Bandera blanca y negra, estás advertido. Cuidado con los límites de pista.", "Bandera de advertencia, blanca y negra. Limpia tu conducción."],
    red_yellow_stripes: ["Pista resbaladiza por delante, bandera roja y amarilla.", "Bandera roja y amarilla, la superficie está resbaladiza.", "Atención, superficie resbaladiza por delante."],
    slow_down: ["Penalización de slow down. Devuelve el tiempo.", "Levanta, tienes una penalización que cumplir."],
    debris: ["Restos en pista.", "Bandera de restos, ojo con la pista."],
    mechanical: ["Bandera mecánica. Entra a boxes esta vuelta para reparar."],
    none: ["Banderas retiradas.", "Pista libre de banderas.", "Ya no hay banderas."],
  },
  flagSectorLine: (line, sectors) => sectors.length === 1
    ? `${line} en el sector ${sectors[0]}.`
    : `${line} en los sectores ${joinWords(sectors, "y")}.`,
  flagSectorClearLine: (cleared, remaining) => sectorClearLine({
    one: "Sector {cleared} despejado.",
    many: "Sectores {cleared} despejados.",
    oneOne: "Sector {cleared} despejado, sector {remaining} sigue en amarillo.",
    oneMany: "Sector {cleared} despejado, sectores {remaining} siguen en amarillo.",
    manyOne: "Sectores {cleared} despejados, sector {remaining} sigue en amarillo.",
    manyMany: "Sectores {cleared} despejados, sectores {remaining} siguen en amarillo.",
  }, cleared, remaining, "y"),
  flagFollowUp: (line) => `Ahora ${uncapitalize(line)}`,
  damage: {
    bodyworkParts: { "front-bodywork": "el frontal", "rear-bodywork": "la parte trasera", "left-bodywork": "el lado izquierdo", "right-bodywork": "el lado derecho", bodywork: "la carrocería" },
    grouped: {
      1: (parts) => `Daños leves: ${joinWords(parts, "y")}. Sigue.`,
      2: (parts) => `Daños graves: ${joinWords(parts, "y")}.`,
      3: (parts) => `Daños críticos: ${joinWords(parts, "y")}. Entra a reparar.`,
    },
    allOver: { 1: "Daños leves por todo el coche. Sigue.", 2: "Daños graves por todo el coche.", 3: "Daños críticos por todo el coche." },
    groupedCritical: (parts) => `Daños críticos: ${joinWords(parts, "y")}.`,
    critical: fillPart(["Daños graves: {part}.", "Esto pinta mal: {part}. Tómatelo con calma.", "Daño fuerte: {part}. Trae el coche a casa."]),
    heavyStop: fillPart(["{Part} está en muy mal estado. Entra a boxes a reparar.", "{Part} está en un estado crítico. Tenemos que entrar a boxes.", "{Part} tiene un daño grave. Entra a boxes a reparar."]),
    parts: {
      "left side of the front wing": "la parte izquierda del alerón delantero",
      "right side of the front wing": "la parte derecha del alerón delantero",
      "rear wing": "el alerón trasero",
      floor: "el fondo plano",
      diffuser: "el difusor",
      sidepod: "el pontón",
      engine: "el motor",
      gearbox: "la caja de cambios",
      "front-left tyre": "el neumático delantero izquierdo",
      "front-left brake": "el freno delantero izquierdo",
      "front-right tyre": "el neumático delantero derecho",
      "front-right brake": "el freno delantero derecho",
      "rear-left tyre": "el neumático trasero izquierdo",
      "rear-left brake": "el freno trasero izquierdo",
      "rear-right tyre": "el neumático trasero derecho",
      "rear-right brake": "el freno trasero derecho",
      "front-left suspension": "la suspensión delantera izquierda",
      "front-right suspension": "la suspensión delantera derecha",
      "rear-left suspension": "la suspensión trasera izquierda",
      "rear-right suspension": "la suspensión trasera derecha",
      aero: "la aerodinámica",
    },
    stage: {
      1: fillPart(["{Part} ha recibido un pequeño golpe, podemos seguir.", "{Part} tiene un daño leve, nada serio.", "{Part} ha sufrido un golpe ligero. Nada de lo que preocuparse.", "{Part} tiene algo de daño, sigue adelante."]),
      2: fillPart(["{Part} tiene muy mala pinta.", "{Part} ha recibido un golpe fuerte.", "{Part} está en mal estado, cuídalo.", "{Part} no tiene buena pinta, estamos perdiendo rendimiento."]),
      3: fillPart(["{Part} está en muy mal estado. Entra a boxes a reparar.", "{Part} está en un estado crítico. Tenemos que entrar a boxes.", "{Part} no aguantará así. Box, box.", "{Part} tiene un daño grave. Entra a boxes a reparar."]),
    },
    lines: {
      "drs-fault": ["Tenemos un fallo de DRS.", "Fallo de DRS detectado."],
      "ers-fault": ["Tenemos un fallo de ERS.", "Fallo de ERS detectado."],
      "engine-blown": ["El motor ha reventado.", "Rotura de motor, ha explotado."],
      "engine-seized": ["El motor se ha gripado.", "Motor gripado, aparca el coche con seguridad."],
      "front-bodywork": ["Algunas abolladuras delante, podemos seguir.", "Daño leve delante, nada serio."],
      "rear-bodywork": ["Algunas abolladuras detrás, podemos seguir.", "Daño leve detrás, nada serio."],
      "left-bodywork": ["Algunas abolladuras a la izquierda, podemos seguir.", "Daño leve a la izquierda, nada serio."],
      "right-bodywork": ["Algunas abolladuras a la derecha, podemos seguir.", "Daño leve a la derecha, nada serio."],
      bodywork: ["Algunas abolladuras en el coche, podemos seguir.", "Daño leve en el coche, nada serio."],
      "coolant-warning": ["La temperatura del refrigerante es alta, vigílala.", "El refrigerante se está calentando."],
      "fuel-pressure-warning": ["Tenemos baja presión de combustible.", "Aviso: presión de combustible baja."],
      "oil-pressure-warning": ["Tenemos baja presión de aceite.", "Aviso: presión de aceite baja."],
      "engine-stalled": ["Has calado el motor.", "Motor calado, intenta arrancarlo de nuevo."],
      "oil-temperature-warning": ["La temperatura del aceite es alta, vigílala.", "El aceite se está calentando."],
      "required-repairs": ["Tienes reparaciones obligatorias que cumplir.", "Reparaciones obligatorias pendientes."],
      "optional-repairs": ["Tenemos daños, pero no hay reparaciones obligatorias.", "El coche está dañado, pero las reparaciones son opcionales."],
      "front-left-tyre-flat": ["El neumático delantero izquierdo está pinchado. Box en esta vuelta.", "Pinchazo delantero izquierdo. Box en esta vuelta."],
      "front-left-wheel-detached": ["Se ha soltado la rueda delantera izquierda. Box en esta vuelta.", "Rueda delantera izquierda perdida. Box en esta vuelta."],
      "front-right-tyre-flat": ["El neumático delantero derecho está pinchado. Box en esta vuelta.", "Pinchazo delantero derecho. Box en esta vuelta."],
      "front-right-wheel-detached": ["Se ha soltado la rueda delantera derecha. Box en esta vuelta.", "Rueda delantera derecha perdida. Box en esta vuelta."],
      "rear-left-tyre-flat": ["El neumático trasero izquierdo está pinchado. Box en esta vuelta.", "Pinchazo trasero izquierdo. Box en esta vuelta."],
      "rear-left-wheel-detached": ["Se ha soltado la rueda trasera izquierda. Box en esta vuelta.", "Rueda trasera izquierda perdida. Box en esta vuelta."],
      "rear-right-tyre-flat": ["El neumático trasero derecho está pinchado. Box en esta vuelta.", "Pinchazo trasero derecho. Box en esta vuelta."],
      "rear-right-wheel-detached": ["Se ha soltado la rueda trasera derecha. Box en esta vuelta.", "Rueda trasera derecha perdida. Box en esta vuelta."],
    },
  },
  experiment: {
    version: (label) => {
      const number = /^v(\d+)$/i.exec(label)?.[1];
      return number === undefined ? `${label}.` : `Versión ${number}.`;
    },
    cleanLaps: (count) => `${capitalize(word(count))} vueltas limpias.`,
    rejected: {
      "track-limits": "Esa no cuenta. Límites de pista.",
      "car-reset": "Esa no cuenta. Se reinició el coche.",
      "incomplete": "Esa no cuenta. Vuelta incompleta.",
      "game-invalid": "Esa no cuenta. El juego la marca como inválida.",
      "pit-lap": "Esa no cuenta. Vuelta de boxes.",
      "session-type": "Esa no cuenta. Tipo de sesión incorrecto.",
      "unknown": "Esa vuelta no cuenta.",
    },
    targetReached: (count) => `Van ${word(count)}. Entra a boxes cuando quieras.`,
    setupFound: "Setup encontrado.",
    lapCounted: (count, target) => `Vuelta válida. ${capitalize(word(count))} de ${word(target)}.`,
  },
};
