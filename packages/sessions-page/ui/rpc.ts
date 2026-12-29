import type { SessionEventBoundary } from "@raceiq/shared/racing/sessions/types";
import { createRpcClient } from "@raceiq/client-platform/rpc/client";
import { client as platformClient } from "@raceiq/client-platform/rpc/platform-client";
import type { SessionRoutes } from "../server";

export const client = createRpcClient<SessionRoutes>();

export const deleteSessions = (ids: number[]) => client.api.sessions["bulk-delete"].$post({ json: { ids } });
export const patchSessionEventBoundary = (sessionId: number, boundary: SessionEventBoundary | null) => client.api.sessions[":id"]["event-boundary"].$patch({ param: { id: String(sessionId) }, json: { boundary } });
export const patchSessionNotes = (sessionId: number, notes: string | null) => client.api.sessions[":id"].notes.$patch({ param: { id: String(sessionId) }, json: { notes } });
export const deleteLaps = (ids: number[]) => platformClient.api.laps["bulk-delete"].$post({ json: { ids } });
export const patchLapNotes = (lapId: number, notes: string | null) => platformClient.api.laps[":id"].notes.$patch({ param: { id: String(lapId) }, json: { notes } });
