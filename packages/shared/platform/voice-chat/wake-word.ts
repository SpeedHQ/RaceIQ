import type { LiveEngineerCalloutLanguage } from "../i18n/callout-languages";

/** The first phrase of each language is the one the app shows. */
export const WAKE_PHRASES: Readonly<Record<LiveEngineerCalloutLanguage, readonly string[]>> = {
  en: ["Engineer", "Race engineer"],
  de: ["Ingenieur", "Renningenieur"],
  fr: ["Ingénieur"],
  it: ["Ingegnere"],
  es: ["Ingeniero"],
  pt: ["Engenheiro"],
  nl: ["Engineer", "Race engineer", "Ingenieur"],
};

const GREETINGS = new Set(["hey", "hi", "hello", "ok", "okay", "he", "hallo", "hoi", "salut", "dis", "ehi", "ciao", "hola", "oye", "ola", "ei"]);
const WORD = /[\p{L}\p{N}]+/gu;

/** Recognition is not consistent about accents. */
const plain = (text: string): string => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * What was said after the wake phrase: empty for the phrase alone, null without it.
 * The phrase has to open the sentence, so talking about an engineer does not wake him.
 */
export function afterWakePhrase(text: string, language: LiveEngineerCalloutLanguage): string | null {
  const spoken = text.normalize("NFC");
  const words = [...spoken.matchAll(WORD)].map((match) => ({ word: plain(match[0]), end: match.index + match[0].length }));
  const start = words[0] && GREETINGS.has(words[0].word) ? 1 : 0;
  for (const phrase of WAKE_PHRASES[language]) {
    const wanted = plain(phrase).split(" ");
    if (!wanted.every((word, index) => words[start + index]?.word === word)) continue;
    return spoken.slice(words[start + wanted.length - 1]!.end).replace(/^[^\p{L}\p{N}]+/u, "").trim();
  }
  return null;
}
