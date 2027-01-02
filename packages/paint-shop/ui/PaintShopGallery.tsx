import { Plus } from "lucide-react";
import { useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { LoadingIndicator } from "@raceiq/client-ui/loading-indicator";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import type { DesignSummary } from "../contracts";
import { GalleryGrid, type GalleryDesign } from "./GalleryGrid";
import { requestErrorText } from "./labels";
import { GuideDialog } from "./GuideDialog";
import { NewDesignDialog } from "./NewDesignDialog";
import { useDeleteDesign, useGallery, usePaintShopCars } from "./queries";
import { designPictureUrl } from "./rpc";

const CARD = "min-w-0 rounded-app-card bg-app-card p-4";

function DeleteDesignDialog({ design, onClose, onDelete }: { design: DesignSummary; onClose(): void; onDelete(): void }) {
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{m.paint_shop_delete_design({ name: design.name })}</DialogTitle>
          <DialogDescription>{m.paint_shop_delete_design_help()}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="app-outline" onClick={onClose}>{m.common_cancel()}</Button>
          <Button variant="app-danger" onClick={onDelete}>{m.common_delete()}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Every saved design with the names and pictures its card shows. */
function useGalleryDesigns(pictureUrl: typeof designPictureUrl) {
  const gallery = useGallery();
  const cars = usePaintShopCars();
  const designs = gallery.data?.map((design): GalleryDesign => {
    const car = cars.data?.find(({ id }) => id === design.carId);
    return {
      ...design,
      carName: car?.name ?? design.carId,
      carKnown: !!car,
      carImageUrl: car?.imageModel ? `/game-images/ac-evo/cars/ac-evo-${car.imageModel}.png` : null,
      pictureUrl: design.previewRevision === null ? null : pictureUrl(design.id, design.previewRevision),
    };
  });
  return { designs, loading: gallery.isPending, failed: gallery.isError && !gallery.data, retry: () => void gallery.refetch() };
}

const PILL = "h-[38px] rounded-full bg-app-card hover:bg-app-card-raised @max-[585px]/paint-shop:w-full";
const ANY_CAR = "any";

interface GalleryFilterProps {
  designs: readonly GalleryDesign[];
  search: string;
  carId: string;
  onSearch(search: string): void;
  onCar(carId: string): void;
}

function GalleryFilter({ designs, search, carId, onSearch, onCar }: GalleryFilterProps) {
  const cars = [...new Map(designs.map((design) => [design.carId, design.carName]))].map(([value, label]) => ({ value, label }));
  return (
    <>
      <input type="search" value={search} onChange={(event) => onSearch(event.target.value)} placeholder={m.paint_shop_search_designs()} aria-label={m.paint_shop_search_designs()} className={`${PILL} w-[220px] min-w-0 px-4 outline-app-accent placeholder:text-app-text-muted focus-visible:outline-2`} />
      <SearchSelect className={`${PILL} w-[200px] border-transparent px-1.5 dark:bg-app-card`} ariaLabel={m.label_car()} placeholder={m.setup_any_car()} value={carId} onChange={onCar} options={[{ value: ANY_CAR, label: m.setup_any_car() }, ...cars]} />
    </>
  );
}

function matching(designs: readonly GalleryDesign[], search: string, carId: string): GalleryDesign[] {
  const wanted = search.trim().toLocaleLowerCase();
  return designs.filter((design) => (carId === ANY_CAR || design.carId === carId) && `${design.name} ${design.carName}`.toLocaleLowerCase().includes(wanted));
}

/** The saved designs the driver searches, or the way to a first one. */
function GalleryDesigns({ designs, shown, onDelete, onCreate }: { designs: readonly GalleryDesign[]; shown: readonly GalleryDesign[]; onDelete(design: GalleryDesign): void; onCreate(carId?: string): void }) {
  if (!designs.length) {
    return (
      <div className={`${CARD} space-y-3`}>
        <h2 className="text-app-body font-semibold text-app-text">{m.paint_shop_gallery_empty()}</h2>
        <p className="text-app-subtext text-app-text-muted">{m.paint_shop_no_designs_help()}</p>
        <NewDesignButton onClick={() => onCreate()} />
      </div>
    );
  }
  if (!shown.length) return <p role="status" className={`${CARD} py-10 text-center text-app-subtext text-app-text-muted`}>{m.paint_shop_gallery_no_match()}</p>;
  return <GalleryGrid designs={shown} onDelete={onDelete} onCreate={onCreate} />;
}

function NewDesignButton({ onClick }: { onClick(): void }) {
  return <button type="button" onClick={onClick} className="inline-flex h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-full bg-app-accent px-[18px] text-app-subtext font-medium whitespace-nowrap text-app-on-filled outline-app-accent hover:bg-app-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 @max-[585px]/paint-shop:w-full"><Plus aria-hidden="true" className="size-4" />{m.paint_shop_new_design()}</button>;
}

/** The start page of the Paint Shop: every saved design, and the way to a new one. */
export function PaintShopGallery({ pictureUrl = designPictureUrl }: { pictureUrl?: typeof designPictureUrl }) {
  const { designs, loading, failed, retry } = useGalleryDesigns(pictureUrl);
  const remove = useDeleteDesign();
  const [search, setSearch] = useState("");
  const [pickedCar, setPickedCar] = useState(ANY_CAR);
  const [creating, setCreating] = useState<{ carId?: string }>();
  const [guideOpen, setGuideOpen] = useState(false);
  const [deleting, setDeleting] = useState<DesignSummary>();
  const carId = designs?.some((design) => design.carId === pickedCar) ? pickedCar : ANY_CAR;
  const create = (car?: string) => setCreating({ carId: car });
  return (
    <div className="@container/paint-shop min-w-0 space-y-4">
      <header className="flex min-w-0 flex-wrap items-center gap-[10px]">
        <h1 className="mr-1 text-logbook-heading leading-[1.2] font-semibold tracking-logbook-heading text-app-text">{m.paint_shop_title()}</h1>
        {!!designs?.length && <>
          <GalleryFilter designs={designs} search={search} carId={carId} onSearch={setSearch} onCar={setPickedCar} />
          <NewDesignButton onClick={() => create()} />
        </>}
        <button type="button" onClick={() => setGuideOpen(true)} className={`${PILL} cursor-pointer px-[18px] text-app-subtext font-medium text-app-text outline-app-accent focus-visible:outline-2`}>{m.analyse_guide_button()}</button>
      </header>
      {remove.error && <p role="alert" className="text-app-subtext text-status-danger">{requestErrorText(remove.error)}</p>}
      {loading && <div className={CARD}><LoadingIndicator label={m.paint_shop_designs_loading()} /></div>}
      {failed && (
        <div role="alert" className={`${CARD} space-y-3`}>
          <p className="text-app-subtext text-status-danger">{m.paint_shop_designs_failed()}</p>
          <Button variant="app-outline" size="app-lg" onClick={retry}>{m.label_retry()}</Button>
        </div>
      )}
      {designs && <GalleryDesigns designs={designs} shown={matching(designs, search, carId)} onDelete={setDeleting} onCreate={create} />}
      <NewDesignDialog open={!!creating} initialCarId={creating?.carId} initialName={m.paint_shop_design_default({ number: (designs?.length ?? 0) + 1 })} onOpenChange={(open) => { if (!open) setCreating(undefined); }} />
      <GuideDialog open={guideOpen} onOpenChange={setGuideOpen} />
      {deleting && <DeleteDesignDialog design={deleting} onClose={() => setDeleting(undefined)} onDelete={() => { remove.mutate(deleting.id); setDeleting(undefined); }} />}
    </div>
  );
}
