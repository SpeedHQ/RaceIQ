import type { GapLine, Variants } from "./types";

export const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
export const uncapitalize = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);
export const present = (...variants: readonly (string | undefined)[]): Variants => variants.filter((variant): variant is string => variant !== undefined);
export const gapLine = (template: string, first: string, second: string): GapLine => ({ withGap: (gap) => template.replace("{gap}", gap), generic: [first, second] });
export const fillPart = (templates: Variants) => (part: string): Variants => templates.map((template) => template.replaceAll("{Part}", capitalize(part)).replaceAll("{part}", part));
export const joinWords = (words: readonly string[], conjunction: string): string =>
  words.length < 2 ? words[0] ?? "" : words.length === 2 ? `${words[0]} ${conjunction} ${words[1]}` : `${words.slice(0, -1).join(", ")} ${conjunction} ${words.at(-1)}`;
interface SectorClearTemplates { one: string; many: string; oneOne: string; oneMany: string; manyOne: string; manyMany: string }
export const sectorClearLine = (templates: SectorClearTemplates, cleared: readonly string[], remaining: readonly string[], conjunction: string): string => {
  const clearedWords = cleared.length === 1 ? cleared[0]! : joinWords(cleared, conjunction);
  const remainingWords = remaining.length === 1 ? remaining[0]! : joinWords(remaining, conjunction);
  const template = remaining.length === 0 ? (cleared.length === 1 ? templates.one : templates.many) : cleared.length === 1
    ? (remaining.length === 1 ? templates.oneOne : templates.oneMany)
    : (remaining.length === 1 ? templates.manyOne : templates.manyMany);
  return template.replaceAll("{cleared}", clearedWords).replaceAll("{remaining}", remainingWords);
};

export interface LapTimeWords {
  words(value: number): string;
  minutes(count: number): string;
  digits: readonly string[];
  point: string;
  flat: string;
}
export function spokenLapTime({ words, minutes: minuteUnit, digits, point, flat }: LapTimeWords, minutes: number, seconds: number, tenth: number): string {
  if (minutes > 0 && seconds === 0 && tenth === 0) return `${minuteUnit(minutes)} ${flat}`;
  if (minutes === 0 && seconds === 0) return `${point} ${digits[tenth]}`;
  const tail = tenth ? `${point} ${digits[tenth]}` : flat;
  if (seconds === 0) return `${minuteUnit(minutes)} ${tail}`;
  return [minutes > 0 ? minuteUnit(minutes) : "", words(seconds), tail].filter(Boolean).join(" ");
}
