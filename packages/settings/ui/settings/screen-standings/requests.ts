import type { ScreenStandingsEditRequest, ScreenStandingsEditStatus, ScreenStandingsGame, ScreenStandingsStatus } from "@raceiq/shared/telemetry/live/screen-standings";
import { createRpcClient } from "@raceiq/client-platform/rpc/client";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import type { ScreenStandingsRoutes } from "../../../server";

const api = createRpcClient<ScreenStandingsRoutes>().api.live["screen-standings"];

export interface StandingsStatusAnswer extends ScreenStandingsStatus { isForbidden?: boolean }

/** The browser keeps the connection open until the body of an answer is read. */
const finish = (response: { text(): Promise<string> }) => response.text();

export async function fetchScreenStandingsStatus(gameId: ScreenStandingsGame): Promise<StandingsStatusAnswer> {
  const response = await api.status.$get({ query: { gameId } });
  // Other devices on the network may not read the screen of this PC.
  if ((response.status as number) === 403) {
    await finish(response);
    return { state: "unsupported", gameId: null, latest: null, isForbidden: true };
  }
  return rpcJson<ScreenStandingsStatus>(response);
}

export async function startBoardEdit(request: ScreenStandingsEditRequest): Promise<string> {
  const { editId } = await rpcJson<{ editId: string }>(await api.edit.$post({ json: request }));
  return editId;
}

/** The backend forgets an edit once another replaced it or some time after it ended. */
export async function fetchBoardEdit(editId: string): Promise<ScreenStandingsEditStatus> {
  const response = await api.edit[":editId"].$get({ param: { editId } });
  if ((response.status as number) === 404) {
    await finish(response);
    return { state: "cancelled" };
  }
  return rpcJson<ScreenStandingsEditStatus>(response);
}

export async function cancelBoardEdit(editId: string): Promise<void> {
  const response = await api.edit[":editId"].$delete({ param: { editId } });
  if (!response.ok && (response.status as number) !== 404) throw new Error(`${response.status} ${response.statusText}`);
}
