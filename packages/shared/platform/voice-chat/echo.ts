const WORD = /[\p{L}\p{N}]+(?:['’]\p{L}+)*/gu;

export function spokenWords(text: string): string[] {
  return text.toLowerCase().match(WORD) ?? [];
}

const pairs = (words: string[]) => words.slice(1).map((word, index) => `${words[index]} ${word}`);

/** Whether heard words are mostly the reply itself, picked up from the speakers. Word pairs tolerate a few recognition errors. */
export function isEcho(heard: string[], reply: string[]): boolean {
  if (heard.length < 2) return heard.every((word) => reply.includes(word));
  const known = new Set(pairs(reply));
  const heardPairs = pairs(heard);
  return heardPairs.filter((pair) => known.has(pair)).length > heardPairs.length / 2;
}
