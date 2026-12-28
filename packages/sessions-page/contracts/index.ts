import type { IbtImportPreview } from "@raceiq/shared/integrations/iracing-ibt-preview";
import type { SessionOwnership } from "@raceiq/shared/racing/sessions/types";

export { validateSessionsSearch } from "./search";
export type { IbtImportPreview };
export type SessionNames = { trackNames: Record<string, string>; carNames: Record<string, string> };
export interface IbtImportPreviewModalProps {
  token: string | null;
  preview: IbtImportPreview;
  importing: boolean;
  ownership: SessionOwnership;
  onOwnershipChange: (value: SessionOwnership) => void;
  onImport: () => void;
  onClose: () => void;
}
