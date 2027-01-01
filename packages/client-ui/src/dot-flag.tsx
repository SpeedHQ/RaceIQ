import { cn } from "@raceiq/frontend-pure/class-names";

const CLOTH_COLUMNS = 12;
const CLOTH_ROWS = 6;
const SQUARE = 2;
const POLE_DOTS = Array.from({ length: 10 }, (_, row) => row);
const COLUMNS = Array.from({ length: CLOTH_COLUMNS }, (_, column) => column);
const ROWS = Array.from({ length: CLOTH_ROWS }, (_, row) => row);

/** A waving finish flag drawn as dots, one row at a time like a dot matrix display. Font size sets its height. */
export function DotFlag({ className }: { className?: string }) {
  return (
    <svg data-testid="dot-flag" aria-hidden="true" viewBox="0 0 13 10" className={cn("h-[1em] w-[1.3em] shrink-0 fill-current", className)}>
      {POLE_DOTS.map((row) => <circle key={row} cx={0.5} cy={row + 0.5} r={0.45} className="opacity-60" />)}
      {COLUMNS.map((column) => (
        <g key={column} className="animate-[dot-flag-wave_1.2s_step-end_infinite] motion-reduce:animate-none" style={{ animationDelay: `${(Math.floor(column / SQUARE) - CLOTH_COLUMNS) * 0.3}s` }}>
          {ROWS.map((row) => {
            const light = (Math.floor(column / SQUARE) + Math.floor(row / SQUARE)) % 2 === 0;
            return <circle key={row} cx={column + 1.5} cy={row + 1.5} r={0.45} className={light ? "" : "opacity-15"} />;
          })}
        </g>
      ))}
    </svg>
  );
}
