import type { NormalizedRect, ScreenStandingsGame, ScreenStandingsRead, ScreenStandingsStatus } from "@raceiq/shared/telemetry/live/screen-standings";
import { createRpcClient } from "@raceiq/client-platform/rpc/client";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import type { ScreenStandingsRoutes } from "../../../server";

const api = createRpcClient<ScreenStandingsRoutes>().api.live["screen-standings"];

const ANSWER_TIMEOUT_MS = 10_000;
const POLL_INTERVAL_MS = 250;

type Answer = Pick<Response, "ok" | "status" | "statusText" | "blob"> & { json(): Promise<unknown> };
interface BoardSnapshot { requestId: string; image: Blob }

/** The desktop app fetches requests on its own schedule, so answers are asked for until one is there or time is up. */
async function waitForAnswer<T>(read: () => Promise<Answer>, parse: (response: Answer) => Promise<T>, signal: AbortSignal): Promise<T> {
  for (;;) {
    signal.throwIfAborted();
    const response = await read();
    if (response.ok) return parse(response);
    if (response.status !== 404) throw new Error(`${response.status} ${response.statusText}`);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

export function isAnswerTimeout(error: unknown): boolean {
  return error instanceof DOMException && error.name === "TimeoutError";
}

export async function fetchScreenStandingsStatus(gameId: ScreenStandingsGame): Promise<ScreenStandingsStatus> {
  const response = await api.status.$get({ query: { gameId } });
  // Other devices on the network may not read the screen of this PC.
  if ((response.status as number) === 403) return { state: "unsupported", gameId: null, latest: null };
  return rpcJson<ScreenStandingsStatus>(response);
}

export async function takeBoardSnapshot(gameId: ScreenStandingsGame, unmounted: AbortSignal): Promise<BoardSnapshot> {
  const signal = AbortSignal.any([unmounted, AbortSignal.timeout(ANSWER_TIMEOUT_MS)]);
  const { requestId } = await rpcJson<{ requestId: string }>(await api.snapshot.$post({ json: { gameId } }, { init: { signal } }));
  const image = await waitForAnswer(
    () => api.snapshot[":requestId"].$get({ param: { requestId } }, { init: { signal } }),
    (response) => response.blob(),
    signal,
  );
  return { requestId, image };
}

export async function testBoardArea({ requestId, gameId, region }: { requestId: string; gameId: ScreenStandingsGame; region: NormalizedRect }): Promise<ScreenStandingsRead> {
  const signal = AbortSignal.timeout(ANSWER_TIMEOUT_MS);
  const { testId } = await rpcJson<{ testId: string }>(await api.snapshot[":requestId"].test.$post({ param: { requestId }, json: { gameId, region } }, { init: { signal } }));
  return waitForAnswer(
    () => api.tests[":testId"].$get({ param: { testId } }, { init: { signal } }),
    (response) => response.json() as Promise<ScreenStandingsRead>,
    signal,
  );
}
