import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, useMessages } from "../bindings";

export function RemoveVoicePackDialog({ languageName, onCancel, onConfirm }: { languageName: string | null; onCancel: () => void; onConfirm: () => void }) {
  const m = useMessages();
  const name = languageName ?? "";
  return <Dialog open={languageName !== null} onOpenChange={(open) => { if (!open) onCancel(); }}>
    <DialogContent size="sm">
      <DialogHeader>
        <DialogTitle>{m.live_engineer_package_remove_title({ language: name })}</DialogTitle>
        <DialogDescription>{m.live_engineer_package_remove_body({ language: name })}</DialogDescription>
      </DialogHeader>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onCancel}>{m.common_cancel()}</Button>
        <Button variant="destructive" onClick={onConfirm}>{m.live_engineer_package_remove()}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
