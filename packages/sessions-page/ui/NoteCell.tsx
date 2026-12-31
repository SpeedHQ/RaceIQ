import { useState } from "react";
import { NotebookPen } from "lucide-react";
import { Button } from "@raceiq/client-ui/button";
import { NoteModal } from "@raceiq/client-ui/NoteModal";
import { m } from "@raceiq/client-platform/messages";

type NoteCellProps = { value?: string; emptyAsIcon?: boolean; onSave: (value: string) => void };

export function NoteCell({ value, emptyAsIcon, onSave }: NoteCellProps) {
  const [open, setOpen] = useState(false);
  const iconOnly = emptyAsIcon && !value;
  return (
    <>
      {open && <NoteModal value={value} onSave={onSave} onClose={() => setOpen(false)} />}
      <Button
        type="button"
        className="ses-note"
        data-empty={value ? undefined : ""}
        aria-label={iconOnly ? m.sessions_add_note() : undefined}
        title={iconOnly ? m.sessions_add_note() : value}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
      >
        {iconOnly ? <NotebookPen aria-hidden="true" className="size-4" /> : value || m.sessions_add_note()}
      </Button>
    </>
  );
}
