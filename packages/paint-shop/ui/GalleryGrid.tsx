import { Link } from "@tanstack/react-router";
import { CarFront, Trash2 } from "lucide-react";
import { useState } from "react";
import { STUDIO_CAR_IMAGE_CLASS } from "@raceiq/client-platform/hooks/dashboard-cars";
import { useCarImageSource } from "@raceiq/client-platform/hooks/game-packs";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { DesignSummary } from "../contracts";

export interface GalleryDesign extends DesignSummary {
  carName: string;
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
    return <img key={pictureUrl} src={pictureUrl} alt="" loading="lazy" decoding="async" onError={() => setFailedUrl(pictureUrl)} className="size-full object-contain" />;
  }
  if (car.src) return <img key={car.key} src={car.src} alt="" loading="lazy" decoding="async" onError={car.onError} className={`size-full ${STUDIO_CAR_IMAGE_CLASS}`} />;
  return <span data-testid="design-no-picture" className="grid size-full place-items-center text-app-text-muted"><CarFront aria-hidden="true" className="size-10" /></span>;
}

/** The look of the gallery: one card per design. */
export function GalleryGrid({ designs, onDelete }: { designs: readonly GalleryDesign[]; onDelete(design: GalleryDesign): void }) {
  return (
    <ul className="grid min-w-0 gap-4 @xl/paint-shop:grid-cols-2 @4xl/paint-shop:grid-cols-3 @7xl/paint-shop:grid-cols-4">
      {designs.map((design) => (
        <li key={design.id} className="relative min-w-0">
          <Link to="/ac-evo/paint-shop/$designId" params={{ designId: design.id }} className="block overflow-hidden rounded-app-card bg-app-card outline-app-accent hover:bg-app-surface-hover focus-visible:outline-2">
            <span className="block aspect-[16/10] bg-app-card-raised"><DesignPicture pictureUrl={design.pictureUrl} carImageUrl={design.carImageUrl} /></span>
            <span className="block min-w-0 p-4 pr-14">
              <span className="block truncate text-app-body font-semibold text-app-text">{design.name}</span>
              <span className="block truncate text-app-label text-app-text-muted">{design.carName}</span>
            </span>
          </Link>
          <Button variant="app-ghost" size="icon" aria-label={m.paint_shop_delete_design({ name: design.name })} onClick={() => onDelete(design)} className="absolute right-3 bottom-4"><Trash2 className="size-4" /></Button>
        </li>
      ))}
    </ul>
  );
}
