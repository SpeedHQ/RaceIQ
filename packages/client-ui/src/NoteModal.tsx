import { useEffect, useRef, useState } from "react";
import { useControlLabels } from "./control-labels";
import { Button } from "./button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./dialog";

export function NoteModal({ value, onSave, onClose }: { value?: string; onSave: (v: string) => void; onClose: () => void }) {
  const labels = useControlLabels();
  const [draft, setDraft] = useState(value ?? "");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  const commit = () => {
    onSave(draft);
    onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{labels.noteTitle()}</DialogTitle>
        </DialogHeader>
        <textarea
          ref={ref}
          rows={5}
          aria-label={labels.noteTitle()}
          className="w-full resize-none rounded-xl bg-app-card-raised px-4 py-3 text-app-subtext text-app-text outline-none placeholder:text-app-text-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-app-accent"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            if (e.key === "Enter" && e.metaKey) commit();
          }}
          placeholder={labels.notePlaceholder()}
        />
        <DialogFooter>
          <Button variant="app-ghost" onClick={onClose}>
            {labels.cancel()}
          </Button>
          <Button className="border-transparent bg-app-accent font-semibold text-app-on-filled hover:bg-app-accent-hover hover:text-app-on-filled" onClick={commit}>
            {labels.save()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
