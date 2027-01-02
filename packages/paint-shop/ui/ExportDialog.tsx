import { CarFront } from "lucide-react";
import { useId, useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { LoadingIndicator } from "@raceiq/client-ui/loading-indicator";
import type { SavedCar } from "../contracts";
import type { DesignSession } from "./design-session";
import { paintErrorText } from "./labels";
import type { PaintStage } from "./painter/paint-stage";
import { useExportLivery, useSavedCars } from "./queries";
import { PaintRequestError } from "./rpc";

function exportErrorText(error: Error): string {
  const code = error instanceof PaintRequestError ? error.failure.code : undefined;
  return code === "stale_revision" ? m.paint_shop_export_stale() : paintErrorText(code);
}

interface SavedCarChoiceProps {
  cars: readonly SavedCar[];
  chosenId: string | undefined;
  disabled: boolean;
  onChoose(savedCarId: string): void;
}

function SavedCarChoice({ cars, chosenId, disabled, onChoose }: SavedCarChoiceProps) {
  const group = useId();
  return (
    <fieldset className="min-w-0 space-y-2" disabled={disabled}>
      <legend className="text-app-label text-app-text-secondary">{m.paint_shop_export_cars()}</legend>
      {cars.map(({ id, savedAt, takesLivery }) => (
        <label key={id} className={`flex items-start gap-2 rounded-2xl p-3.5 ${id === chosenId ? "bg-app-selected" : "bg-app-card-raised"} ${takesLivery ? "cursor-pointer" : ""}`}>
          <input type="radio" name={group} value={id} checked={id === chosenId} disabled={!takesLivery} onChange={() => onChoose(id)} className="mt-0.5 accent-app-accent" />
          <span className="min-w-0">
            <span className={`block text-app-detail font-medium ${takesLivery ? "text-app-text" : "text-app-text-muted"}`}>{m.paint_shop_export_saved_at({ date: new Date(savedAt).toLocaleString(getLocale(), { dateStyle: "medium", timeStyle: "short" }) })}</span>
            {!takesLivery && <span className="block text-app-label text-app-text-muted">{m.paint_shop_export_not_plain()}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** What stands in for the choice while there is no car to choose. */
function NoChoice({ loaded, loading, onRetry }: { loaded: boolean; loading: boolean; onRetry(): void }) {
  if (loaded) {
    return (
      <div role="status" className="space-y-1">
        <p className="text-app-body font-semibold text-app-text">{m.paint_shop_export_no_car()}</p>
        <p className="text-app-subtext text-app-text-secondary">{m.paint_shop_export_no_car_help()}</p>
      </div>
    );
  }
  if (loading) return <LoadingIndicator label={m.paint_shop_export_cars_loading()} />;
  return (
    <div role="alert" className="space-y-3">
      <p className="text-app-subtext text-status-danger">{m.paint_shop_export_cars_failed()}</p>
      <Button variant="app-outline" size="app-lg" onClick={onRetry}>{m.label_retry()}</Button>
    </div>
  );
}

/** The saved cars a design can go on; the first one that takes a livery is chosen until the driver picks another. */
function useSavedCarChoice(designId: string) {
  const { data, isFetching, refetch } = useSavedCars(designId);
  const [pickedId, pick] = useState<string>();
  const usable = data?.filter(({ takesLivery }) => takesLivery) ?? [];
  return { cars: data ?? [], chosen: usable.find(({ id }) => id === pickedId) ?? usable[0], pick, loaded: !!data, loading: isFetching, retry: () => void refetch() };
}

function ExportActions({ chosen, exporting, onExport, onCancel }: Pick<ExportFormProps, "exporting" | "onExport" | "onCancel"> & { chosen: SavedCar | undefined }) {
  return (
    <DialogFooter>
      <Button variant="app-outline" disabled={exporting} onClick={onCancel}>{m.common_cancel()}</Button>
      <Button variant="app-primary" disabled={!chosen || exporting} onClick={() => { if (chosen) onExport(chosen.id); }}>
        <span aria-live="polite">{exporting ? m.paint_shop_export_working() : m.paint_shop_export_start()}</span>
      </Button>
    </DialogFooter>
  );
}

interface ExportFormProps {
  designId: string;
  exporting: boolean;
  error: Error | null;
  onExport(savedCarId: string): void;
  onCancel(): void;
}

function ExportForm({ designId, exporting, error, onExport, onCancel }: ExportFormProps) {
  const { cars, chosen, pick, loaded, loading, retry } = useSavedCarChoice(designId);
  return (
    <>
      {!chosen && <NoChoice loaded={loaded} loading={loading} onRetry={retry} />}
      {cars.length > 0 && <SavedCarChoice cars={cars} chosenId={chosen?.id} disabled={exporting} onChoose={pick} />}
      {chosen?.otherLivery && <p role="status" className="min-w-0 break-words text-app-label text-status-warning">{m.paint_shop_export_other_livery({ name: chosen.otherLivery })}</p>}
      {error && <p role="alert" className="text-app-subtext text-status-danger">{exportErrorText(error)}</p>}
      <ExportActions chosen={chosen} exporting={exporting} onExport={onExport} onCancel={onCancel} />
    </>
  );
}

/** Puts the open design on one of the driver's saved cars in the game. */
export function ExportDesign({ session, stage }: { session: DesignSession; stage: PaintStage | undefined }) {
  const [open, setOpen] = useState(false);
  const { mutate, reset, isPending, isSuccess, error } = useExportLivery(session);
  const show = (next: boolean) => {
    if (isPending) return;
    if (next) reset();
    setOpen(next);
  };
  return (
    <>
      <Button variant="app-outline" size="app-lg" disabled={!stage} onClick={() => show(true)}><CarFront className="size-4" />{m.paint_shop_export_open()}</Button>
      {stage && (
        <Dialog open={open} onOpenChange={show}>
          <DialogContent showCloseButton={false} layout="scrollable">
            <DialogHeader>
              <DialogTitle>{m.paint_shop_export_open()}</DialogTitle>
              <DialogDescription>{m.paint_shop_export_help()}</DialogDescription>
            </DialogHeader>
            {isSuccess ? (
              <>
                <p role="status" className="text-app-body text-app-text">{m.paint_shop_export_done()}</p>
                <DialogFooter><Button variant="app-outline" onClick={() => show(false)}>{m.common_close()}</Button></DialogFooter>
              </>
            ) : (
              <ExportForm designId={session.read().saved.id} exporting={isPending} error={error} onExport={(savedCarId) => mutate({ stage, savedCarId })} onCancel={() => show(false)} />
            )}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
