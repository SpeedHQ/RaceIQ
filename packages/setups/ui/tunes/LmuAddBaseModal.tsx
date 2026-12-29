import { useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { useExperiment } from "../queries/experiments";
import { useLmuSetupFiles } from "../queries/lmu-setups";
import { AddBaseDialog, useAddBaseSubmit } from "./AddBaseModal";
import { LmuBaseSetupField, lmuFilesFor } from "./LmuBaseSetupField";

/** Adds another root to an LMU experiment from the setups LMU has saved for its car. */
export function LmuAddBaseModal({ sessionId, onClose }: { sessionId: number; onClose: () => void }) {
  const listing = useLmuSetupFiles();
  const { data: experiment } = useExperiment(sessionId);
  const [path, setPath] = useState("");
  const files = lmuFilesFor(listing.data?.files ?? [], { car: experiment?.carId ?? experiment?.carName });
  const selected = files.find((file) => file.path === path);
  const missing = selected ? null : m.experiment_missing_setup();
  const form = useAddBaseSubmit({ sessionId, base: { pending: false, resolve: async () => selected?.path }, blocked: !selected, onClose });
  return (
    <AddBaseDialog form={form} missing={missing} onClose={onClose}>
      <LmuBaseSetupField files={files} listing={listing} value={path} onChange={setPath} />
    </AddBaseDialog>
  );
}
