import { VOICE_CHAT_MAX_KEY_TERMS } from "@raceiq/shared/platform/voice-chat/protocol";

/** Bias toward the session's car, track and corner names. Unvalidated on real driver recordings. */
export const KEY_TERM_BOOST = 2;

/** Characters the model can spell; a term using any other character makes sherpa-onnx drop every term. */
export function modelAlphabet(tokens: string): Set<string> {
  const alphabet = new Set([" "]);
  for (const line of tokens.split("\n")) {
    const token = line.split(" ")[0].replace("▁", "");
    if (token.length === 1) alphabet.add(token);
  }
  return alphabet;
}

/** Text-to-token table that sherpa-onnx needs to encode key terms; the English archive does not ship one. */
export function bpeVocabFromTokens(tokens: string): string {
  return tokens
    .split("\n")
    .map((line) => line.split(" ")[0])
    .filter((token) => token && token !== "<blk>")
    .map((token, rank) => `${token}\t${-rank}\n`)
    .join("");
}

export function hotwords(keyTerms: readonly string[], alphabet: Set<string>): string | undefined {
  const usable = new Set<string>();
  for (const term of keyTerms.slice(0, VOICE_CHAT_MAX_KEY_TERMS)) {
    const text = term.replace(/[\s/]+/g, " ").trim();
    if (text && [...text].every((character) => alphabet.has(character))) usable.add(text);
  }
  return usable.size > 0 ? [...usable].join("/") : undefined;
}
