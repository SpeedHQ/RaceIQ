const COLORS = [
  { fill: "bg-comparison-lap-a", text: "text-comparison-lap-a" },
  { fill: "bg-comparison-lap-b", text: "text-comparison-lap-b" },
  { fill: "bg-(--visualization-series-6)", text: "text-(--visualization-series-6)" },
  { fill: "bg-(--visualization-series-4)", text: "text-(--visualization-series-4)" },
] as const;

export const MAX_COMPARED = COLORS.length;

export function setupLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

export function setupLetterColor(index: number): string {
  return COLORS[index]!.text;
}

/** The letter a picked setup goes by, or an empty ring for one that is not picked. */
export function SetupLetter({ index }: { index: number | null }) {
  if (index === null) return <span aria-hidden="true" className="size-6 shrink-0 rounded-full border border-app-border-hover" />;
  return <span className={`grid size-6 shrink-0 place-items-center rounded-full text-app-label font-bold text-app-on-filled ${COLORS[index]!.fill}`}>{setupLetter(index)}</span>;
}
