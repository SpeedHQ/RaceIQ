import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { invalidateDashboardQueries } from "@raceiq/client-platform/hooks/dashboard";
import { SessionImportModal } from "./SessionImportModal";

export function SessionsImport({ gameId, SetupImport, onClose }: Pick<Parameters<typeof SessionImportModal>[0], "gameId" | "SetupImport" | "onClose">) {
  const queryClient = useQueryClient();
  return (
    <SessionImportModal
      gameId={gameId}
      SetupImport={SetupImport}
      onClose={onClose}
      onImported={() => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.sessions });
        void queryClient.invalidateQueries({ queryKey: queryKeys.laps });
        void queryClient.invalidateQueries({ queryKey: queryKeys.userTunes });
        invalidateDashboardQueries();
      }}
    />
  );
}
