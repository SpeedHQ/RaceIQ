import type { NamedSegment } from "./named-segments";

const EPSILON = 1e-6;

function wrap(fraction: number): number {
  const wrapped = ((fraction % 1) + 1) % 1;
  return wrapped > 1 - EPSILON ? 0 : wrapped;
}

/** Cut a segment that crosses the lap start. A corner stays one piece, so its turn is never listed twice. */
function splitAtStart(segment: NamedSegment, startFrac: number, overflow: number): NamedSegment[] {
  const late = { startFrac, endFrac: 1 };
  const early = { startFrac: 0, endFrac: overflow };
  if (segment.type === "straight") {
    const group = segment.group ?? (segment.name || undefined);
    const piece = group ? { ...segment, group } : segment;
    return [{ ...piece, ...early }, { ...piece, ...late }];
  }
  const [kept, rest] = 1 - startFrac >= overflow ? [late, early] : [early, late];
  return [{ ...segment, ...kept }, { type: "straight", name: "", ...rest }];
}

/** Move segments to a lap that starts elsewhere. `offset` is where the old start falls on the new lap. */
export function shiftSegments(segments: NamedSegment[], offset: number): NamedSegment[] {
  if (!offset) return segments;
  const moved = segments
    .flatMap((segment) => {
      const startFrac = wrap(segment.startFrac + offset);
      const endFrac = startFrac + segment.endFrac - segment.startFrac;
      return endFrac > 1 + EPSILON
        ? splitAtStart(segment, startFrac, endFrac - 1)
        : [{ ...segment, startFrac, endFrac: Math.min(endFrac, 1) }];
    })
    .sort((a, b) => a.startFrac - b.startFrac);

  const joined: NamedSegment[] = [];
  for (const segment of moved) {
    const previous = joined.at(-1);
    const continues = previous?.type === "straight" && segment.type === "straight"
      && previous.name === segment.name && segment.startFrac - previous.endFrac < EPSILON;
    if (continues) previous.endFrac = segment.endFrac;
    else joined.push(segment);
  }
  return joined;
}
