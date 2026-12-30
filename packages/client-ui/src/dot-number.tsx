import { cn } from "@raceiq/frontend-pure/class-names";

/** Seven rows per character, each a five-bit mask with the leftmost dot in the highest bit. */
const GLYPHS: Readonly<Record<string, readonly number[]>> = {
  0: [14, 17, 19, 21, 25, 17, 14],
  1: [4, 12, 4, 4, 4, 4, 14],
  2: [14, 17, 1, 2, 4, 8, 31],
  3: [31, 2, 4, 2, 1, 17, 14],
  4: [2, 6, 10, 18, 31, 2, 2],
  5: [31, 16, 30, 1, 1, 17, 14],
  6: [6, 8, 16, 30, 17, 17, 14],
  7: [31, 1, 2, 4, 8, 8, 8],
  8: [14, 17, 17, 14, 17, 17, 14],
  9: [14, 17, 17, 15, 1, 2, 12],
  ":": [0, 12, 12, 0, 12, 12, 0],
  ".": [0, 0, 0, 0, 0, 12, 12],
  ",": [0, 0, 0, 0, 0, 4, 8],
  "+": [0, 0, 4, 14, 4, 0, 0],
  "-": [0, 0, 0, 14, 0, 0, 0],
  "−": [0, 0, 0, 14, 0, 0, 0],
};
const ROWS = 7;
const DIGIT_COLUMNS = 5;
/** Columns up to the next character, with the gap. */
const ADVANCE: Readonly<Record<string, number>> = { ":": 3, ".": 3, ",": 3, "+": 4, "-": 4, "−": 4 };
/** A sign belongs to the number after it, unless it stands between two digits as in a range. */
const NUMBERS = /((?:(?<!\d)[+−-])?\d[\d:.,]*)/;
const DOT = "a.45.45 0 1 0 .9 0a.45.45 0 1 0-.9 0";

function drawDots(text: string): { path: string; columns: number } {
  let path = "";
  let left = 0;
  for (const character of text) {
    const advance = ADVANCE[character];
    const offset = advance ? left - 1 : left;
    GLYPHS[character]!.forEach((row, y) => {
      for (let x = 0; x < DIGIT_COLUMNS; x++) {
        if ((row >> (DIGIT_COLUMNS - 1 - x)) & 1) path += `M${(offset + x + 0.05).toFixed(2)} ${y + 0.5}${DOT}`;
      }
    });
    left += advance ?? DIGIT_COLUMNS + 1;
  }
  return { path, columns: left - 1 };
}

/**
 * A formatted value with its digits and their sign drawn as dots. Font size sets the digit height, text color the dots.
 * Units and values without digits stay plain text. The full value stays readable and copyable as text.
 */
export function DotNumber({ value, className }: { value: string; className?: string }) {
  if (!/\d/.test(value)) return <span className={className}>{value}</span>;
  return (
    <span className={cn("relative inline-flex max-w-full items-baseline gap-[0.12em] whitespace-nowrap leading-none", className)}>
      <span className="absolute inset-0 overflow-hidden opacity-0">{value}</span>
      {value.split(NUMBERS).map((part, index) => {
        const text = part.trim();
        if (text === "") return null;
        if (index % 2 === 0) return <span key={index} aria-hidden="true" data-text={text} className="shrink-0 text-[0.55em] font-normal opacity-70 before:content-[attr(data-text)]" />;
        const { path, columns } = drawDots(text);
        return (
          <svg key={index} aria-hidden="true" viewBox={`0 0 ${columns} ${ROWS}`} preserveAspectRatio="xMinYMax meet" className="pointer-events-none h-[1em] min-w-0 shrink fill-current" style={{ width: `${(columns / ROWS).toFixed(3)}em` }}>
            <path d={path} />
          </svg>
        );
      })}
    </span>
  );
}
