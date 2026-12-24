import { useQueryClient } from "@tanstack/react-query";
import { useSessionsPageHost } from "./host";
import { SessionImportModal } from "./SessionImportModal";

export function SessionsImport({ gameId, onClose }: Pick<Parameters<typeof SessionImportModal>[0], "gameId" | "onClose">) {
  const { queryKeys, invalidateDashboardQueries } = useSessionsPageHost();
  const queryClient = useQueryClient();
  return (
    <SessionImportModal
      gameId={gameId}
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
