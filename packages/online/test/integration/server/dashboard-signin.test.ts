import { afterEach, expect, test } from "bun:test";
import { Effect } from "effect";
import { createDashboardSignIn } from "../../../server/dashboard-signin";
import { createWorkerApi } from "../../../server/worker-api";
import { startFakeOnlineServer } from "../../../dev-server/fake-online-server";

const callback = "http://127.0.0.1:3117/api/auth/discord/callback?flow=flow-1";
const originalNow = Date.now;
let close: (() => Promise<void>) | null = null;
afterEach(async () => { Date.now = originalNow; await close?.(); close = null; });

async function setup() {
  const server = await startFakeOnlineServer();
  close = () => server.close();
  const signIn = createDashboardSignIn(createWorkerApi({ baseUrl: server.origin }));
  const answer = async (authorizationUrl: string) => (await fetch(authorizationUrl, { redirect: "manual" })).headers.get("location")!;
  const complete = (attemptId: string, url: string) => Effect.runPromise(signIn.complete(attemptId, url));
  return { server, signIn, answer, complete };
}

test("only an address on this PC can receive the answer", async () => {
  const { signIn } = await setup();
  for (const address of ["http://192.168.1.20:3117/callback", "https://raceiq.example/callback", "http://localhost:3117/callback", "http://127.0.0.1/callback", `${callback}&state=x`]) {
    expect(() => signIn.begin(address)).toThrow("unsupported_return_address");
  }
});

test("a completed sign-in hands over its session once", async () => {
  const { signIn, answer, complete } = await setup();
  const { attemptId, authorizationUrl } = signIn.begin(callback);
  expect(() => signIn.consume(attemptId)).toThrow();
  const url = await answer(authorizationUrl);
  expect(await complete(attemptId, url)).toEqual({ userId: "e2e-online-user" });
  await expect(complete(attemptId, url)).rejects.toMatchObject({ code: "auth_failed" });
  expect(signIn.consume(attemptId).profile.userId).toBe("e2e-online-user");
  expect(() => signIn.consume(attemptId)).toThrow();
});

test("a changed address, a wrong state and a refusal all fail and use the attempt up", async () => {
  const { server, signIn, answer, complete } = await setup();
  const changes: ((url: URL) => void)[] = [
    (url) => { url.hostname = "localhost"; }, (url) => { url.pathname = "/other"; }, (url) => { url.searchParams.set("flow", "flow-2"); },
    (url) => { url.searchParams.set("state", "wrong"); }, (url) => { url.searchParams.append("code", "second"); }, (url) => { url.hash = "x"; },
  ];
  for (const change of changes) {
    const { attemptId, authorizationUrl } = signIn.begin(callback);
    const genuine = await answer(authorizationUrl);
    const changed = new URL(genuine);
    change(changed);
    await expect(complete(attemptId, changed.href)).rejects.toMatchObject({ code: "auth_failed" });
    await expect(complete(attemptId, genuine)).rejects.toMatchObject({ code: "auth_failed" });
  }
  expect(server.requests["POST /v1/auth/token"]).toBeUndefined();
  server.control({ cancelSignIn: true });
  const { attemptId, authorizationUrl } = signIn.begin(callback);
  await expect(complete(attemptId, await answer(authorizationUrl))).rejects.toMatchObject({ code: "auth_cancelled" });
});

test("attempts expire, can be cancelled and are limited", async () => {
  const { signIn, answer, complete } = await setup();
  const cancelled = signIn.begin(callback);
  signIn.cancel(cancelled.attemptId);
  await expect(complete(cancelled.attemptId, await answer(cancelled.authorizationUrl))).rejects.toThrow();
  for (let count = 0; count < 128; count++) signIn.begin(callback);
  expect(() => signIn.begin(callback)).toThrow("too_many_attempts");
  Date.now = () => originalNow() + 11 * 60_000;
  expect(() => signIn.begin(callback)).not.toThrow();
});

test("cancelling while the server answers ends the session it handed out", async () => {
  const { server, signIn, answer, complete } = await setup();
  const { attemptId, authorizationUrl } = signIn.begin(callback);
  const completing = complete(attemptId, await answer(authorizationUrl));
  signIn.cancel(attemptId);
  await expect(completing).rejects.toMatchObject({ code: "auth_failed" });
  expect(() => signIn.consume(attemptId)).toThrow();
  expect(server.requests["POST /v1/auth/sign-out"]).toBe(server.requests["POST /v1/auth/token"]);
});
