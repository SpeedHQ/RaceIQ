import type { RecordingDirectoryMoveStatus, RecordingDirectoryPreflight, RecordingLayoutMigrationStatus } from "../../contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import { useDashboardAuth } from "@raceiq/client-platform/rpc/dashboard-auth";
import { errorWithBodyCode } from "@raceiq/client-platform/rpc/rpc-error";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";

function isPreflight(body: unknown): body is RecordingDirectoryPreflight {
  return !!body && typeof body === "object"
    && "current" in body && typeof body.current === "string"
    && "destination" in body && typeof body.destination === "string"
    && "containsFiles" in body && typeof body.containsFiles === "boolean";
}

export function usePreflightRecordingDirectory() {
  return useMutation({
    mutationKey: [...queryKeys.recordingDirectoryMove, "preflight"],
    mutationFn: async (directory: string): Promise<RecordingDirectoryPreflight> => {
      const response = await client.api.storage["recording-directory"].preflight.$post({ json: { directory } });
      const body: unknown = await response.json();
      if (!response.ok) throw errorWithBodyCode("recording-directory-preflight", body);
      if (!isPreflight(body)) throw new Error("recording-directory-preflight-response");
      return body;
    },
  });
}

export function useSelectRecordingDirectory() {
  return useMutation({
    mutationKey: queryKeys.recordingDirectorySelect,
    mutationFn: async (directory?: string) => {
      const response = await client.api.storage["select-directory"].$post({ json: directory ? { directory } : {} });
      const body: unknown = await response.json();
      if (!response.ok) throw errorWithBodyCode("select-directory", body);
      if (!body || typeof body !== "object" || !("directory" in body) || !(typeof body.directory === "string" || body.directory === null)) throw new Error("select-directory-response");
      return { directory: body.directory };
    },
  });
}

export function useRecordingLayoutMigration() {
  const { status } = useDashboardAuth();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.recordingLayoutMigration,
    enabled: !status.pending && status.authenticated,
    queryFn: async (): Promise<RecordingLayoutMigrationStatus> => {
      const response = await client.api.storage["layout-migration"].$get();
      if (!response.ok) throw new Error("layout-migration-status");
      const next = await response.json() as RecordingLayoutMigrationStatus;
      const previous = queryClient.getQueryData<RecordingLayoutMigrationStatus>(queryKeys.recordingLayoutMigration);
      if (previous?.progress.status === "running" && ["success", "partial", "error"].includes(next.progress.status)) {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.storageSessions }),
          queryClient.invalidateQueries({ queryKey: queryKeys.splitMigration }),
          queryClient.invalidateQueries({ queryKey: queryKeys.sessions }),
          queryClient.invalidateQueries({ queryKey: queryKeys.laps }),
          queryClient.invalidateQueries({ queryKey: queryKeys.recordingDirectoryStatus }),
          queryClient.invalidateQueries({ queryKey: queryKeys.settings }),
          queryClient.invalidateQueries({ queryKey: queryKeys.cacheStatus }),
        ]);
      }
      return next;
    },
    refetchInterval: (current) => current.state.data?.progress.status === "running" ? 1000 : false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  return query;
}

export function useStartRecordingLayoutMigration() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: queryKeys.recordingLayoutMigrationStart,
    mutationFn: async (directory?: string) => {
      const response = await client.api.storage["layout-migration"].$post({ json: directory ? { directory } : {} });
      const body = await response.json();
      if (!response.ok) throw errorWithBodyCode("layout-migration-start", body);
      return body;
    },
    onSuccess: (_data, directory) => {
      const current = queryClient.getQueryData<RecordingLayoutMigrationStatus>(queryKeys.recordingLayoutMigration);
      if (current) queryClient.setQueryData<RecordingLayoutMigrationStatus>(queryKeys.recordingLayoutMigration, {
        ...current,
        destinationDirectory: directory ?? current.directory,
        progress: { ...current.progress, status: "running", phase: "organizing", error: null },
      });
      else queryClient.setQueryData<RecordingLayoutMigrationStatus>(queryKeys.recordingLayoutMigration, {
        directory: "", destinationDirectory: directory ?? null, fileCount: 0, sessionCount: 0,
        progress: { status: "running", phase: "organizing", done: 0, total: 0, migrated: 0, failed: 0, error: null },
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.recordingLayoutMigration });
    },
  });
}


export function useRecordingDirectoryStatus() {
  const { status } = useDashboardAuth();
  const queryClient = useQueryClient();
  return useQuery({ queryKey: queryKeys.recordingDirectoryStatus, enabled: !status.pending && status.authenticated, queryFn: async () => {
    const response = await client.api.storage["recording-directory"].$get();
    if (!response.ok) throw new Error("status");
    const next = await response.json() as RecordingDirectoryMoveStatus;
    const previous = queryClient.getQueryData<RecordingDirectoryMoveStatus>(queryKeys.recordingDirectoryStatus);
    if (previous?.state === "moving" && next.state !== "moving") {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.settings }),
        queryClient.invalidateQueries({ queryKey: queryKeys.recordingLayoutMigration }),
        queryClient.invalidateQueries({ queryKey: queryKeys.storageSessions }),
        queryClient.invalidateQueries({ queryKey: queryKeys.sessions }),
        queryClient.invalidateQueries({ queryKey: queryKeys.laps }),
        queryClient.invalidateQueries({ queryKey: queryKeys.cacheStatus }),
      ]);
    }
    return next;
  }, refetchInterval: (query) => query.state.data?.state === "moving" ? 500 : false });
}


export function useMoveRecordingDirectory() {
  const queryClient = useQueryClient();
  return useMutation({ mutationKey: queryKeys.recordingDirectoryMove, mutationFn: async (directory: string) => {
    const response = await client.api.storage["recording-directory"].$post({ json: { directory } });
    const body = await response.json();
    if (!response.ok) throw Object.assign(new Error("move"), { code: (body as { code?: string }).code });
    return body as { operationId: string; noOp: boolean };
  }, onSettled: async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.recordingDirectoryStatus }),
      queryClient.invalidateQueries({ queryKey: queryKeys.settings }),
      queryClient.invalidateQueries({ queryKey: queryKeys.recordingLayoutMigration }),
    ]);
  }, onError: async () => {
    await Promise.all([queryClient.refetchQueries({ queryKey: queryKeys.recordingDirectoryStatus }), queryClient.invalidateQueries({ queryKey: queryKeys.settings })]);
  }, onSuccess: async (result) => {
    if ("operationId" in result && !result.noOp) {
      const current = queryClient.getQueryData<RecordingDirectoryMoveStatus>(queryKeys.recordingDirectoryStatus);
      if (current) queryClient.setQueryData<RecordingDirectoryMoveStatus>(queryKeys.recordingDirectoryStatus, {
        ...current, operationId: result.operationId, state: "moving", phase: "copying", completedFiles: 0, totalFiles: 0, code: null, error: null,
      });
    }
    await Promise.all([queryClient.invalidateQueries({ queryKey: queryKeys.settings }), queryClient.invalidateQueries({ queryKey: queryKeys.storageSessions }), queryClient.invalidateQueries({ queryKey: queryKeys.sessions }), queryClient.invalidateQueries({ queryKey: queryKeys.laps }), queryClient.invalidateQueries({ queryKey: queryKeys.cacheStatus })]);
  } });
}
