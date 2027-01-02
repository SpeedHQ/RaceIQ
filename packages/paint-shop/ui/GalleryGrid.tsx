import { Link } from "@tanstack/react-router";
import { CarFront, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { STUDIO_CAR_IMAGE_CLASS } from "@raceiq/client-platform/hooks/dashboard-cars";
import { useCarImageSource } from "@raceiq/client-platform/hooks/game-packs";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { DesignSummary } from "../contracts";
import { paintedOn } from "./labels";

export interface GalleryDesign extends DesignSummary {
  carName: string;
  /** Whether the car is in the catalogue, so it can be painted again. */
  carKnown: boolean;
  /** Null when the catalogue has no picture of the car. */
  carImageUrl: string | null;
  /** Null when the design has no picture of its own. */
  pictureUrl: string | null;
}

/** The design's own picture, else the car's catalogue image, else a neutral stand-in. */
function DesignPicture({ pictureUrl, carImageUrl }: Pick<GalleryDesign, "pictureUrl" | "carImageUrl">) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const car = useCarImageSource("ac-evo", carImageUrl);
  if (pictureUrl && pictureUrl !== failedUrl) {
    return <img key={pictureUrl} src={pictureUrl} alt="" loading="lazy" decoding="async" onError={() => setFailedUrl(pictureUrl)} className="size-full scale-120 object-contain" />;
  }
  if (car.src) return <img key={car.key} src={car.src} alt="" loading="lazy" decoding="async" onError={car.onError} className={`size-full ${STUDIO_CAR_IMAGE_CLASS}`} />;
  return <span data-testid="design-no-picture" className="grid size-full place-items-center text-app-text-muted"><CarFront aria-hidden="true" className="size-10" /></span>;
}

const PRESSABLE = "outline-app-accent focus-visible:outline-2 motion-safe:transition-colors motion-safe:duration-[120ms]";

function DesignTile({ design, onDelete }: { design: GalleryDesign; onDelete(): void }) {
  return (
    <li className="relative w-[calc(50%-6px)] min-w-0 @xl/paint-shop:w-[200px]">
      <Link to="/ac-evo/paint-shop/$designId" params={{ designId: design.id }} className={`block rounded-2xl p-2 hover:bg-app-card-raised ${PRESSABLE}`}>
        <span className="block aspect-[16/10]"><DesignPicture pictureUrl={design.pictureUrl} carImageUrl={design.carImageUrl} /></span>
        <span className="block min-w-0 pt-2 pr-9 pl-1">
          <span className="block truncate text-app-subtext font-semibold text-app-text">{design.name}</span>
          <span className="block truncate text-app-label text-app-text-muted">{paintedOn(design.updatedAt)}</span>
        </span>
      </Link>
      <Button variant="app-ghost" size="icon" aria-label={m.paint_shop_delete_design({ name: design.name })} onClick={onDelete} className="absolute right-1 bottom-2"><Trash2 className="size-4" /></Button>
    </li>
  );
}

interface GalleryGridProps {
  designs: readonly GalleryDesign[];
  onDelete(design: GalleryDesign): void;
  onCreate(carId: string): void;
}

/** One card per painted car with its designs inside, the car painted last first. */
export function GalleryGrid({ designs, onDelete, onCreate }: GalleryGridProps) {
  const cars = new Map<string, GalleryDesign[]>();
  for (const design of designs) cars.set(design.carId, [...(cars.get(design.carId) ?? []), design]);
  return (
    <div className="flex min-w-0 flex-wrap gap-[14px]">
      {[...cars].map(([carId, [first, ...others]]) => first && (
        <section key={carId} aria-label={first.carName} className="min-w-0 max-w-full grow basis-full rounded-app-card bg-app-card px-4 pt-4 pb-3 @xl/paint-shop:basis-auto">
          <div className="flex items-baseline justify-between gap-5 px-1 pb-2">
            <h2 className="min-w-0 truncate text-app-body font-semibold text-app-text">{first.carName}</h2>
            <span className="text-app-subtext text-app-text-muted">{others.length + 1}</span>
          </div>
          <ul className="flex min-w-0 flex-wrap gap-3">
            {[first, ...others].map((design) => <DesignTile key={design.id} design={design} onDelete={() => onDelete(design)} />)}
            {first.carKnown && (
              <li className="w-[calc(50%-6px)] @xl/paint-shop:w-24">
                <button type="button" aria-label={m.paint_shop_new_for_car({ car: first.carName })} onClick={() => onCreate(carId)} className={`flex size-full min-h-28 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl bg-app-card-raised p-2 text-center text-app-label text-app-text-secondary hover:bg-app-selected hover:text-app-text ${PRESSABLE}`}>
                  <Plus aria-hidden="true" className="size-5" />{m.paint_shop_new_design()}
                </button>
              </li>
            )}
          </ul>
        </section>
      ))}
    </div>
  );
}
