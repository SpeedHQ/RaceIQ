import * as m from "@raceiq/client-platform/messages";
import { cn } from "@raceiq/frontend-pure/class-names";
import { DRIVER_TRAIT_IDS, type DriverTrait, type DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";
import { PRESSABLE } from "../logbook/styles";
import { changeMark, changeTone, formatNumber, TONE_TEXT, traitName, traitSpoken } from "./format";

const RADIUS = 100;
const LINE = "[vector-effect:non-scaling-stroke]";
const MIN_CORNERS = 3;

/** Clockwise from the top, like the corners of the drawing. */
const PLACES = [
  "col-start-2 row-start-1 justify-self-center items-center text-center",
  "col-start-3 row-start-2 items-start text-left",
  "col-start-3 row-start-3 items-start text-left",
  "col-start-2 row-start-4 justify-self-center items-center text-center",
  "col-start-1 row-start-3 items-end text-right",
  "col-start-1 row-start-2 items-end text-right",
];

function point(corner: number, value: number): string {
  const angle = -Math.PI / 2 + (corner * 2 * Math.PI) / DRIVER_TRAIT_IDS.length;
  const radius = (RADIUS * value) / 100;
  return `${(Math.cos(angle) * radius).toFixed(2)},${(Math.sin(angle) * radius).toFixed(2)}`;
}

function Drawing({ traits }: { traits: DriverTrait[] | null }) {
  const corners = (traits ?? []).map((trait, corner) => ({ corner, now: trait.current.score, before: trait.previous.score })).filter(({ now }) => now !== null);
  const drawn = corners.length >= MIN_CORNERS;
  return (
    <svg viewBox="-88 -102 176 204" className="col-start-2 row-span-2 row-start-2 h-auto w-full self-center overflow-visible" aria-hidden="true" data-testid="driver-fingerprint-graph">
      {[33, 66, 100].map((ring) => (
        <polygon key={ring} points={DRIVER_TRAIT_IDS.map((_, corner) => point(corner, ring)).join(" ")} className={`fill-none stroke-app-border ${LINE}`} />
      ))}
      {DRIVER_TRAIT_IDS.map((id, corner) => {
        if (traits?.[corner]?.unavailableReason === "unsupported-by-game") return null;
        const [x, y] = point(corner, 100).split(",");
        return <line key={id} x1="0" y1="0" x2={x} y2={y} className={`stroke-app-border ${LINE}`} />;
      })}
      {drawn && corners.every(({ before }) => before !== null) && (
        <polygon points={corners.map(({ corner, before }) => point(corner, before ?? 0)).join(" ")} className={`fill-none stroke-app-text-muted [stroke-dasharray:4_4] ${LINE}`} data-testid="driver-fingerprint-previous" />
      )}
      {drawn && <polygon points={corners.map(({ corner, now }) => point(corner, now ?? 0)).join(" ")} className={`fill-app-accent/25 stroke-app-accent stroke-2 ${LINE}`} data-testid="driver-fingerprint-current" />}
    </svg>
  );
}

function ScoreLine({ trait }: { trait: DriverTrait }) {
  if (trait.unavailableReason === "unsupported-by-game") return <span>{m.driver_not_in_this_game()}</span>;
  if (trait.current.score === null) return <span className="font-semibold">—</span>;
  return (
    <span className="font-semibold tabular-nums">
      {formatNumber(trait.current.score)} <span className={`ml-1 ${TONE_TEXT[changeTone(trait)]}`}>{changeMark(trait.delta)}</span>
    </span>
  );
}

/** Without `traits` the labels keep their places while the profile loads. */
export function TraitRadar({ traits, chosen, onChoose }: { traits: DriverTrait[] | null; chosen: DriverTraitId | null; onChoose: (id: DriverTraitId) => void }) {
  return (
    <div role="group" aria-label={m.driver_style_fingerprint()} className="my-2 grid grid-cols-[minmax(92px,1fr)_minmax(0,280px)_minmax(92px,1fr)] grid-rows-[auto_1fr_1fr_auto]">
      <Drawing traits={traits} />
      {DRIVER_TRAIT_IDS.map((id, corner) => {
        const trait = traits?.[corner];
        const pressed = id === chosen;
        return (
          <button
            key={id}
            type="button"
            disabled={!trait}
            aria-pressed={pressed}
            aria-label={trait && traitSpoken(trait)}
            onClick={() => onChoose(id)}
            className={cn(
              PRESSABLE,
              "flex min-h-[46px] min-w-[92px] flex-col justify-center self-center rounded-[10px] px-2 py-1 leading-snug hyphens-auto [overflow-wrap:anywhere] disabled:cursor-default",
              PLACES[corner],
              pressed ? "bg-app-selected" : trait && "hover:bg-app-card-raised",
              trait?.unavailableReason === "unsupported-by-game" ? "text-app-text-muted" : "text-app-text",
            )}
          >
            <span>{traitName(id)}</span>
            {trait ? <ScoreLine trait={trait} /> : <span>&nbsp;</span>}
          </button>
        );
      })}
    </div>
  );
}
