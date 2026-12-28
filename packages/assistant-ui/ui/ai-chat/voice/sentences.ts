export const MAX_SPEECH_CHARS = 500;

const SENTENCE_END = /[.!?…]+["'”’)\]]*(?=\s)|\n/;

function speakableText(markdown: string): string {
  return markdown
    .replace(/(^|\n)[ \t]*(```|~~~)[\s\S]*?(\n[ \t]*\2[^\n]*|$)/g, "$1")
    .replace(/<\/?[a-zA-Z][^>\n]*>/g, "")
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, "")
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/!?\[[^\]\n]*(\]\([^)\n]*)?$/, "")
    .replace(/https?:\/\/\S+/g, "")
    .split("\n")
    .filter((line) => !/^\s*(\||`{1,3}$|~{1,3}$)|^\s*:?-{2,}.*\|/.test(line) && !/^\s*([-*_])(\s*\1){2,}\s*$/.test(line))
    .map((line) => line.replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)+/, ""))
    .join("\n")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(?<![\p{L}\p{N}])[*_]|[*_](?![\p{L}\p{N}])/gu, "");
}

function splitPoint(text: string): number {
  const window = text.slice(0, MAX_SPEECH_CHARS);
  const clause = Math.max(...[",", ";", ":", "—"].map((mark) => window.lastIndexOf(mark)));
  if (clause > 0) return clause + 1;
  const word = text.slice(0, MAX_SPEECH_CHARS + 1).lastIndexOf(" ");
  return word > 0 ? word : MAX_SPEECH_CHARS;
}

/** Turns a growing Markdown reply into speakable sentences, each returned once. */
export class SentenceSplitter {
  private consumed = 0;

  push(markdown: string, final = false): string[] {
    const text = speakableText(markdown);
    const sentences: string[] = [];
    const emit = (length: number) => {
      const sentence = text.slice(this.consumed, this.consumed + length).replace(/\s+/g, " ").trim();
      this.consumed += length;
      if (/[\p{L}\p{N}]/u.test(sentence)) sentences.push(sentence);
    };
    while (this.consumed < text.length) {
      const rest = text.slice(this.consumed);
      const match = SENTENCE_END.exec(rest);
      const end = match ? match.index + match[0].length : final ? rest.length : undefined;
      if (end !== undefined && end <= MAX_SPEECH_CHARS) emit(end);
      else if (rest.length > MAX_SPEECH_CHARS) emit(splitPoint(rest));
      else break;
    }
    return sentences;
  }
}
