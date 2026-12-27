import { useState } from "react";
import { Button } from "@raceiq/client-ui/button";
import { NoteModal } from "@raceiq/client-ui/NoteModal";
import { m } from "@raceiq/client-platform/messages";

type NoteCellProps = { value?: string; onSave: (value: string) => void };

export function NoteCell({ value, onSave }: NoteCellProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {open && <NoteModal value={value} onSave={onSave} onClose={() => setOpen(false)} />}
      <Button
        type="button"
        className="ses-note"
        data-empty={value ? undefined : ""}
        title={value}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
      >
        {value || m.sessions_add_note()}
      </Button>
    </>
  );
}
