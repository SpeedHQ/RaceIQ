import { Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { Label } from "@raceiq/client-ui/label";
import { NativeSelect } from "@raceiq/client-ui/native-select";
import type { PaintDesign } from "../contracts";

export function NewDesignForm({ initialName, disabled, onCreate, onCancel }: { initialName: string; disabled: boolean; onCreate(name: string): void; onCancel?(): void }) {
  const id = useId();
  const [name, setName] = useState(initialName);
  return (
    <form className="flex min-w-0 flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); onCreate(name.trim()); }}>
      <div className="min-w-0 space-y-1.5">
        <Label htmlFor={id} className="text-app-label text-app-text-secondary">{m.paint_shop_design_name()}</Label>
        <AppInput id={id} value={name} maxLength={48} onChange={(event) => setName(event.target.value)} className="min-w-0" />
      </div>
      <Button type="submit" variant="app-outline" size="app-lg" disabled={disabled || !name.trim()}>{m.paint_shop_create_design()}</Button>
      {onCancel && <Button variant="app-ghost" size="app-lg" onClick={onCancel}>{m.common_cancel()}</Button>}
    </form>
  );
}

interface DesignPickerProps {
  designs: readonly PaintDesign[];
  design: PaintDesign;
  canCreate: boolean;
  onPick(designId: string): void;
  onCreate(name: string): void;
  onDelete(design: PaintDesign): void;
}

export function DesignPicker({ designs, design, canCreate, onPick, onCreate, onDelete }: DesignPickerProps) {
  const id = useId();
  const [naming, setNaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  if (naming) {
    return <NewDesignForm initialName={m.paint_shop_design_default({ number: designs.length + 1 })} disabled={!canCreate} onCancel={() => setNaming(false)} onCreate={(name) => { setNaming(false); onCreate(name); }} />;
  }
  return (
    <div className="flex min-w-0 flex-wrap items-end gap-2">
      <div className="min-w-0 space-y-1.5">
        <Label htmlFor={id} className="text-app-label text-app-text-secondary">{m.paint_shop_design()}</Label>
        <NativeSelect id={id} value={design.id} onChange={(event) => onPick(event.target.value)}>
          {designs.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
        </NativeSelect>
      </div>
      <Button variant="app-outline" disabled={!canCreate} onClick={() => setNaming(true)}><Plus className="size-4" />{m.paint_shop_new_design()}</Button>
      <Button variant="app-ghost" size="icon" aria-label={m.paint_shop_delete_design({ name: design.name })} onClick={() => setDeleting(true)}><Trash2 className="size-4" /></Button>
      <Dialog open={deleting} onOpenChange={setDeleting}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{m.paint_shop_delete_design({ name: design.name })}</DialogTitle>
            <DialogDescription>{m.paint_shop_delete_design_help()}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="app-outline" onClick={() => setDeleting(false)}>{m.common_cancel()}</Button>
            <Button variant="app-danger" onClick={() => { setDeleting(false); onDelete(design); }}>{m.common_delete()}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
