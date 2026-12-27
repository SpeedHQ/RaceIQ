import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { m } from "@raceiq/client-platform/messages";
import { ImportSetupFile, useAcEvoCars } from "@raceiq/setups/ui";

export function AcEvoSetupImport({ file, onClose }: { file: File; onClose: () => void }) {
  const { data: cars = [] } = useAcEvoCars();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="lg" layout="scrollable" showCloseButton={false}>
        <DialogHeader><DialogTitle variant="import">{m.import_import_setup()}</DialogTitle></DialogHeader>
        <ImportSetupFile gameId="ac-evo" routePrefix="/ac-evo" gameLabel="AC EVO" cars={cars} initialFile={file} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}
