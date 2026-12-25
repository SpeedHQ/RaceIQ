import { CALLOUT_LOCALES } from "@raceiq/live-engineer-core/callout-locales";
import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";

type Unit = "s" | "ms" | "km/h" | "mph" | "km" | "m" | "cm" | "mm" | "ft" | "kg" | "lb" | "bar" | "psi" | "kPa" | "rpm" | "°C" | "°F" | "°" | "%";
type UnitWords = readonly [one: string, many: string];

interface SpokenWords {
  point: string;
  plus: string;
  minus: string;
  to: string;
  turn: string;
  minute: UnitWords;
  thousands(count: number, words: string): string;
  units: Readonly<Record<Unit, UnitWords>>;
}

const SPOKEN_WORDS: Readonly<Record<LiveEngineerCalloutLanguage, SpokenWords>> = {
  en: {
    point: "point", plus: "plus", minus: "minus", to: "to", turn: "turn", minute: ["one minute", "minutes"],
    thousands: (_, words) => `${words} thousand `,
    units: {
      s: ["one second", "seconds"], ms: ["one millisecond", "milliseconds"], "km/h": ["one kilometre an hour", "kilometres an hour"],
      mph: ["one mile an hour", "miles an hour"], km: ["one kilometre", "kilometres"], m: ["one metre", "metres"], cm: ["one centimetre", "centimetres"],
      mm: ["one millimetre", "millimetres"], ft: ["one foot", "feet"], kg: ["one kilo", "kilos"], lb: ["one pound", "pounds"], bar: ["one bar", "bar"],
      psi: ["one P S I", "P S I"], kPa: ["one kilopascal", "kilopascals"], rpm: ["one R P M", "R P M"], "°C": ["one degree", "degrees"],
      "°F": ["one degree", "degrees"], "°": ["one degree", "degrees"], "%": ["one percent", "percent"],
    },
  },
  de: {
    point: "Komma", plus: "plus", minus: "minus", to: "bis", turn: "Kurve", minute: ["eine Minute", "Minuten"],
    thousands: (count, words) => `${count === 1 ? "ein" : words}tausend`,
    units: {
      s: ["eine Sekunde", "Sekunden"], ms: ["eine Millisekunde", "Millisekunden"], "km/h": ["ein Stundenkilometer", "Stundenkilometer"],
      mph: ["eine Meile pro Stunde", "Meilen pro Stunde"], km: ["ein Kilometer", "Kilometer"], m: ["ein Meter", "Meter"], cm: ["ein Zentimeter", "Zentimeter"],
      mm: ["ein Millimeter", "Millimeter"], ft: ["ein Fuß", "Fuß"], kg: ["ein Kilo", "Kilo"], lb: ["ein Pfund", "Pfund"], bar: ["ein Bar", "Bar"],
      psi: ["ein P S I", "P S I"], kPa: ["ein Kilopascal", "Kilopascal"], rpm: ["eine Umdrehung pro Minute", "Umdrehungen pro Minute"], "°C": ["ein Grad", "Grad"],
      "°F": ["ein Grad", "Grad"], "°": ["ein Grad", "Grad"], "%": ["ein Prozent", "Prozent"],
    },
  },
  fr: {
    point: "virgule", plus: "plus", minus: "moins", to: "à", turn: "virage", minute: ["une minute", "minutes"],
    thousands: (count, words) => count === 1 ? "mille " : `${words} mille `,
    units: {
      s: ["une seconde", "secondes"], ms: ["une milliseconde", "millisecondes"], "km/h": ["un kilomètre heure", "kilomètres heure"],
      mph: ["un mile à l'heure", "miles à l'heure"], km: ["un kilomètre", "kilomètres"], m: ["un mètre", "mètres"], cm: ["un centimètre", "centimètres"],
      mm: ["un millimètre", "millimètres"], ft: ["un pied", "pieds"], kg: ["un kilo", "kilos"], lb: ["une livre", "livres"], bar: ["un bar", "bars"],
      psi: ["un P S I", "P S I"], kPa: ["un kilopascal", "kilopascals"], rpm: ["un tour par minute", "tours par minute"], "°C": ["un degré", "degrés"],
      "°F": ["un degré", "degrés"], "°": ["un degré", "degrés"], "%": ["un pour cent", "pour cent"],
    },
  },
  it: {
    point: "virgola", plus: "più", minus: "meno", to: "a", turn: "curva", minute: ["un minuto", "minuti"],
    thousands: (count, words) => count === 1 ? "mille " : `${words}mila `,
    units: {
      s: ["un secondo", "secondi"], ms: ["un millisecondo", "millisecondi"], "km/h": ["un chilometro orario", "chilometri orari"],
      mph: ["un miglio orario", "miglia orarie"], km: ["un chilometro", "chilometri"], m: ["un metro", "metri"], cm: ["un centimetro", "centimetri"],
      mm: ["un millimetro", "millimetri"], ft: ["un piede", "piedi"], kg: ["un chilo", "chili"], lb: ["una libbra", "libbre"], bar: ["un bar", "bar"],
      psi: ["un P S I", "P S I"], kPa: ["un kilopascal", "kilopascal"], rpm: ["un giro al minuto", "giri al minuto"], "°C": ["un grado", "gradi"],
      "°F": ["un grado", "gradi"], "°": ["un grado", "gradi"], "%": ["uno per cento", "per cento"],
    },
  },
  es: {
    point: "coma", plus: "más", minus: "menos", to: "a", turn: "curva", minute: ["un minuto", "minutos"],
    thousands: (count, words) => count === 1 ? "mil " : `${words} mil `,
    units: {
      s: ["un segundo", "segundos"], ms: ["un milisegundo", "milisegundos"], "km/h": ["un kilómetro por hora", "kilómetros por hora"],
      mph: ["una milla por hora", "millas por hora"], km: ["un kilómetro", "kilómetros"], m: ["un metro", "metros"], cm: ["un centímetro", "centímetros"],
      mm: ["un milímetro", "milímetros"], ft: ["un pie", "pies"], kg: ["un kilo", "kilos"], lb: ["una libra", "libras"], bar: ["un bar", "bares"],
      psi: ["un P S I", "P S I"], kPa: ["un kilopascal", "kilopascales"], rpm: ["una vuelta por minuto", "vueltas por minuto"], "°C": ["un grado", "grados"],
      "°F": ["un grado", "grados"], "°": ["un grado", "grados"], "%": ["uno por ciento", "por ciento"],
    },
  },
  pt: {
    point: "vírgula", plus: "mais", minus: "menos", to: "a", turn: "curva", minute: ["um minuto", "minutos"],
    thousands: (count, words) => count === 1 ? "mil " : `${words} mil `,
    units: {
      s: ["um segundo", "segundos"], ms: ["um milissegundo", "milissegundos"], "km/h": ["um quilómetro por hora", "quilómetros por hora"],
      mph: ["uma milha por hora", "milhas por hora"], km: ["um quilómetro", "quilómetros"], m: ["um metro", "metros"], cm: ["um centímetro", "centímetros"],
      mm: ["um milímetro", "milímetros"], ft: ["um pé", "pés"], kg: ["um quilo", "quilos"], lb: ["uma libra", "libras"], bar: ["um bar", "bar"],
      psi: ["um P S I", "P S I"], kPa: ["um quilopascal", "quilopascais"], rpm: ["uma rotação por minuto", "rotações por minuto"], "°C": ["um grau", "graus"],
      "°F": ["um grau", "graus"], "°": ["um grau", "graus"], "%": ["um por cento", "por cento"],
    },
  },
  nl: {
    point: "komma", plus: "plus", minus: "min", to: "tot", turn: "bocht", minute: ["één minuut", "minuten"],
    thousands: (count, words) => `${count === 1 ? "" : words}duizend `,
    units: {
      s: ["één seconde", "seconden"], ms: ["één milliseconde", "milliseconden"], "km/h": ["één kilometer per uur", "kilometer per uur"],
      mph: ["één mijl per uur", "mijl per uur"], km: ["één kilometer", "kilometer"], m: ["één meter", "meter"], cm: ["één centimeter", "centimeter"],
      mm: ["één millimeter", "millimeter"], ft: ["één voet", "voet"], kg: ["één kilo", "kilo"], lb: ["één pond", "pond"], bar: ["één bar", "bar"],
      psi: ["één P S I", "P S I"], kPa: ["één kilopascal", "kilopascal"], rpm: ["één toer per minuut", "toeren per minuut"], "°C": ["één graad", "graden"],
      "°F": ["één graad", "graden"], "°": ["één graad", "graden"], "%": ["één procent", "procent"],
    },
  },
};

const LAP_TIME = /(?<![\p{L}\p{N}.,:])(\d{1,2}):([0-5]\d)[.,](\d{1,3})(?![\p{L}\p{N}:])/gu;
const TURN_RANGE = /(?<![\p{L}\p{N}])(T\d{1,2})\s?[-–]\s?T?(?=\d{1,2}(?![\p{L}\p{N}]))/gu;
const TURN = /(?<![\p{L}\p{N}])T(\d{1,2})(?![\p{L}\p{N}])/gu;
const SEGMENT = /(?<![\p{L}\p{N}])S(\d{1,2})(?![\p{L}\p{N}])/gu;
const NUMBER_RANGE = /(?<![\p{L}\p{N}.,:–-])(\d+(?:[.,]\d+)?)\s?[-–]\s?(?=\d+(?:[.,]\d+)?(?![\d–-]))/gu;
const QUANTITY = /(?<![\p{L}\p{N}.,:])([+−-]?)(\d+)(?:([.,])(\d+))?(?:\s?(km\/h|mph|kPa|km|cm|mm|ms|kg|lb|bar|psi|rpm|ft|°C|°F|°|%|s|m))?(?![\p{L}\p{N}]|[.,:]\d)/gu;

interface ParsedNumber {
  whole: number;
  fraction: string;
  grouped: boolean;
}

function parseNumber(digits: string, separator: string | undefined, decimals: string, language: LiveEngineerCalloutLanguage): ParsedNumber {
  const grouped = language === "en" && separator === "," && decimals.length === 3;
  if (grouped) return { whole: Number(digits + decimals), fraction: "", grouped };
  return { whole: Number(digits), fraction: decimals, grouped };
}

function withSign(sign: string, value: string, words: SpokenWords): string {
  if (!sign) return value;
  return `${sign === "+" ? words.plus : words.minus} ${value}`;
}

/** Pocket TTS takes plain text with no phoneme input, so telemetry notation has to be spelled as words. */
export function spokenText(text: string, language: LiveEngineerCalloutLanguage): string {
  const locale = CALLOUT_LOCALES[language];
  const words = SPOKEN_WORDS[language];

  const integer = (value: number): string => {
    if (value < 1000) return locale.integerWords(value);
    const count = Math.floor(value / 1000);
    const rest = value % 1000;
    return `${words.thousands(count, locale.integerWords(count))}${rest ? locale.integerWords(rest) : ""}`.trim();
  };
  const amount = (whole: number, fraction: string, [one, many]: UnitWords): string => {
    if (whole === 1 && !fraction) return one;
    const spoken = decimal(whole, fraction);
    return `${language === "es" && !fraction ? spoken.replace(/veintiuno$/, "veintiún").replace(/uno$/, "un") : spoken} ${many}`;
  };
  const decimal = (whole: number, fraction: string): string =>
    fraction ? `${integer(whole)} ${words.point} ${Array.from(fraction, (digit) => locale.digitWords[Number(digit)]).join(" ")}` : integer(whole);
  const duration = (seconds: number, fraction: string): string => {
    if (seconds < 60) return amount(seconds, fraction, words.units.s);
    const minutes = amount(Math.floor(seconds / 60), "", words.minute);
    return seconds % 60 || fraction ? `${minutes} ${amount(seconds % 60, fraction, words.units.s)}` : minutes;
  };
  const measure = (whole: number, fraction: string, unit: Unit | undefined): string => {
    if (!unit) return decimal(whole, fraction);
    return unit === "s" ? duration(whole, fraction) : amount(whole, fraction, words.units[unit]);
  };

  return text
    .replace(LAP_TIME, (_, minutes: string, seconds: string, fraction: string) => duration(Number(minutes) * 60 + Number(seconds), fraction))
    .replace(/#\s?(?=\d)/g, "")
    .replace(TURN_RANGE, `$1 ${words.to} `)
    .replace(TURN, (_, turn: string) => `${words.turn} ${integer(Number(turn))}`)
    .replace(SEGMENT, (_, segment: string) => `S ${integer(Number(segment))}`)
    .replace(NUMBER_RANGE, `$1 ${words.to} `)
    .replace(QUANTITY, (match: string, sign: string, digits: string, separator: string | undefined, decimals = "", unit?: Unit) => {
      const { whole, fraction, grouped } = parseNumber(digits, separator, decimals, language);
      if (whole > 999_999 || (!sign && !unit && !fraction && !grouped)) return match;
      return withSign(sign, measure(whole, fraction, unit), words);
    });
}
