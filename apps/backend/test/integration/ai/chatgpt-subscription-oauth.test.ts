import { expect, test } from "bun:test";
import {
  createChatGptOAuthClient,
  listenForChatGptAuthorization,
} from "../../../src/runtime/chatgpt-subscription-oauth";
import { clientId, hostId, tokenFields } from "../../support/chatgpt-oauth";

test("the real loopback listener consumes one callback and drops a cancelled in-flight grant", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const upstream = Promise.withResolvers<Response>();
  let calls = 0;
  const oauth = createChatGptOAuthClient((_url, init) => {
    calls++;
    started.resolve(init?.signal as AbortSignal);
    return upstream.promise;
  });
  const listener = listenForChatGptAuthorization(oauth, hostId, null);
  try {
    const params = new URL(listener.authorizationUrl).searchParams;
    const callback = new URL(params.get("redirect_uri")!);
    expect(callback.hostname).toBe("127.0.0.1");
    callback.search = new URLSearchParams({ state: "wrong", code: "code", client_id: clientId }).toString();
    expect((await fetch(callback)).status).toBe(400);
    expect(calls).toBe(0);
    callback.searchParams.set("state", params.get("state")!);
    const inFlight = fetch(callback);
    const exchangeSignal = await started.promise;
    expect((await fetch(callback)).status).toBe(409);
    listener.cancel();
    expect(await listener.outcome).toEqual({ status: "cancelled" });
    expect(exchangeSignal.aborted).toBe(true);
    upstream.resolve(Response.json(tokenFields));
    const response = await inFlight;
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(calls).toBe(1);
  } finally {
    listener.cancel();
    upstream.resolve(Response.json(tokenFields));
  }
});
