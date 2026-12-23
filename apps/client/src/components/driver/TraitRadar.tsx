import type { DriverTrait } from "@raceiq/shared/racing/driver-profile/overview";
import { changeMark, changeTone, formatNumber, traitName } from "./format";

const CENTER_X = 240;
const CENTER_Y = 160;
const RADIUS = 90;
const LABEL_RADIUS = 110;
const MAX_LINE_LENGTH = 20;
const TONE_FILL = { good: "fill-severity-nominal", bad: "fill-severity-critical", neutral: "fill-app-text-muted" };

function labelLines(name: string): string[] {
  const breakAt = name.length > MAX_LINE_LENGTH ? name.lastIndexOf(" ") : -1;
  return breakAt > 0 ? [name.slice(0, breakAt), name.slice(breakAt + 1)] : [name];
}

export function TraitRadar({ traits }: { traits: DriverTrait[] }) {
  const angle = (index: number) => -Math.PI / 2 + (index * 2 * Math.PI) / traits.length;
  const point = (index: number, radius: number) => [CENTER_X + Math.cos(angle(index)) * radius, CENTER_Y + Math.sin(angle(index)) * radius];
  const polygon = (values: number[]) => values.map((value, index) => point(index, (RADIUS * value) / 100).join(",")).join(" ");
  const previous = traits.flatMap((trait) => (trait.previous.score === null ? [] : [trait.previous.score]));
  return (
    <svg viewBox="0 0 480 320" className="mx-auto mt-2 h-auto w-full max-w-lg overflow-visible text-app-heading sm:text-app-detail" aria-hidden="true" data-testid="driver-fingerprint-graph">
      {[33, 66, 100].map((ring) => (
        <polygon key={ring} points={polygon(traits.map(() => ring))} className="fill-none stroke-app-border" />
      ))}
      {traits.map((trait, index) => {
        const [x, y] = point(index, RADIUS);
        return <line key={trait.id} x1={CENTER_X} y1={CENTER_Y} x2={x} y2={y} className="stroke-app-border" />;
      })}
      {previous.length === traits.length && <polygon points={polygon(previous)} className="fill-none stroke-app-text-muted [stroke-dasharray:4_4]" data-testid="driver-fingerprint-previous" />}
      <polygon points={polygon(traits.map((trait) => trait.current.score ?? 0))} className="fill-app-accent/25 stroke-app-accent stroke-2" data-testid="driver-fingerprint-current" />
      {traits.map((trait, index) => {
        const [x, y] = point(index, LABEL_RADIUS);
        const cos = Math.cos(angle(index));
        const anchor = Math.abs(cos) < 0.2 ? "middle" : cos > 0 ? "start" : "end";
        const offset = Math.sin(angle(index)) < -0.9 ? -12 : 0;
        return (
          <text key={trait.id} x={x} y={y + offset} textAnchor={anchor} className="fill-app-text">
            {labelLines(traitName(trait.id)).map((line, lineIndex) => (
              <tspan key={line} x={x} dy={lineIndex === 0 ? undefined : "1.25em"}>{line}</tspan>
            ))}
            <tspan x={x} dy="1.25em" className="font-semibold">
              {formatNumber(trait.current.score ?? 0)}
              <tspan dx="0.5em" className={TONE_FILL[changeTone(trait)]}>
                {changeMark(trait.delta)}
              </tspan>
            </tspan>
          </text>
        );
      })}
    </svg>
  );
}
