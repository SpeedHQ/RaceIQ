import { spyOn } from "bun:test";

interface RequestCall {
  method: string;
  path: string;
  search: URLSearchParams;
  gameId: string | null;
  /** Parsed when the request sends text, otherwise as sent. */
  body: any;
}

type Reply = object | ((call: RequestCall) => unknown);

function readCall(input: RequestInfo | URL, init: RequestInit = {}): RequestCall {
  const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
  return {
    method: init.method ?? "GET",
    path: url.pathname,
    search: url.searchParams,
    gameId: new Headers(init.headers).get("x-game-id"),
    body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
  };
}

/** Answers every request in memory until `mock.restore()`. Routes are "METHOD /path"; an unlisted one answers 404. */
export function answerRequests(routes: Record<string, Reply>): RequestCall[] {
  const calls: RequestCall[] = [];
  const answer = async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = readCall(input, init);
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    const reply: unknown = await (typeof route === "function" ? route(call) : route);
    if (reply instanceof Response) return reply;
    return reply == null ? Response.json({ error: `No answer for ${call.path}` }, { status: 404 }) : Response.json(reply);
  };
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(answer, { preconnect: fetch.preconnect }));
  return calls;
}
