import { useNavigate } from "@tanstack/react-router";
import { useId, useState, type FormEvent } from "react";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { Label } from "@raceiq/client-ui/label";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { requestErrorText } from "./labels";
import { useCreateDesign, usePaintShopCars } from "./queries";

interface NewDesignFormProps {
  initialCarId: string;
  initialName: string;
  onCancel(): void;
}

function NewDesignForm({ initialCarId, initialName, onCancel }: NewDesignFormProps) {
  const id = useId();
  const navigate = useNavigate();
  const cars = usePaintShopCars();
  const create = useCreateDesign();
  const [carId, setCarId] = useState(initialCarId);
  const [name, setName] = useState(initialName);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate({ carId, name: name.trim() }, { onSuccess: (design) => void navigate({ to: "/ac-evo/paint-shop/$designId", params: { designId: design.id } }) });
  };
  return (
    <form className="min-w-0 space-y-4" onSubmit={submit}>
      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={`${id}-car`} className="text-app-label text-app-text-secondary">{m.label_car()}</Label>
        <SearchSelect
          id={`${id}-car`}
          ariaLabel={m.label_car()}
          placeholder={m.tune_search_car_placeholder()}
          value={carId}
          onChange={setCarId}
          options={(cars.data ?? []).map((car) => ({ value: car.id, label: car.name }))}
          disabled={!cars.data || create.isPending}
          clearOnOpen
        />
      </div>
      <div className="min-w-0 space-y-1.5">
        <Label htmlFor={`${id}-name`} className="text-app-label text-app-text-secondary">{m.paint_shop_design_name()}</Label>
        <AppInput id={`${id}-name`} value={name} maxLength={48} disabled={create.isPending} onChange={(event) => setName(event.target.value)} className="w-full min-w-0" />
      </div>
      {cars.isError && <p role="alert" className="text-app-subtext text-status-danger">{m.paint_shop_cars_failed()}</p>}
      {create.error && <p role="alert" className="text-app-subtext text-status-danger">{requestErrorText(create.error)}</p>}
      <DialogFooter>
        <Button variant="app-outline" onClick={onCancel}>{m.common_cancel()}</Button>
        <Button type="submit" variant="app-primary" disabled={!carId || !name.trim() || create.isPending}>{m.paint_shop_create_design()}</Button>
      </DialogFooter>
    </form>
  );
}

/** Asks for the car and the name of a design, creates it and opens it. */
export function NewDesignDialog({ open, initialCarId = "", initialName, onOpenChange }: { open: boolean; initialCarId?: string; initialName: string; onOpenChange(open: boolean): void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{m.paint_shop_new_design()}</DialogTitle>
          <DialogDescription>{m.paint_shop_pick_car()}</DialogDescription>
        </DialogHeader>
        <NewDesignForm initialCarId={initialCarId} initialName={initialName} onCancel={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
