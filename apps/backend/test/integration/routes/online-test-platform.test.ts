import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRaceIqOnlineService } from "@raceiq/online/server/service";
import { OnlineStateStorage } from "@raceiq/online/server/state-storage";
import type { OnlineState } from "@raceiq/online/contracts";
import { createOnlineRoutes } from "@raceiq/online/server/routes";
import { readOnlineTestPlatform, createOnlineTestFetch, createOnlineTestKeystore } from "../../../src/integrations/online-test-platform";

const environment = {
  NODE_ENV: "test", RACEIQ_E2E: "1", RACEIQ_E2E_ONLINE_ORIGIN: "http://127.0.0.1:12345",
};

test("E2E cannot select live credentials or hosted origins through missing or unsafe configuration", () => {
  expect(readOnlineTestPlatform({ NODE_ENV: "production" })).toBeNull();
  for (const override of [
    { NODE_ENV: "production" }, { RACEIQ_E2E_ONLINE_ORIGIN: undefined },
    { RACEIQ_E2E_ONLINE_ORIGIN: "https://not-loopback.invalid" },
    { RACEIQ_E2E_ONLINE_ORIGIN: "http://user:password@127.0.0.1:12345" },
    { RACEIQ_E2E_ONLINE_ORIGIN: "http://127.0.0.1:12345/hidden?target=elsewhere" },
    { RACEIQ_E2E_KEYSTORE_PATH: "relative/credentials.json" },
  ]) expect(() => readOnlineTestPlatform({ ...environment, ...override })).toThrow();
});

test("isolated application credential stores never carry a previous launch's session", async () => {
  const first = createOnlineTestKeystore();
  const restarted = createOnlineTestKeystore();
  await first.setSecret("raceiq-online-session", "fixture-session-token");
  expect(await restarted.getSecret("raceiq-online-session")).toBe("");
  expect(await first.getSecret("raceiq-online-session")).toBe("fixture-session-token");
  await first.setSecret("raceiq-online-session", "");
  expect(await first.getSecret("raceiq-online-session")).toBe("");
});

test("explicit E2E credential fixture survives a new app instance", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-online-keystore-"));
  const path = join(directory, "credentials.json");
  try {
    const first = createOnlineTestKeystore(path);
    await first.setSecret("raceiq-online-session", "fixture-session-token");
    const restarted = createOnlineTestKeystore(path);
    expect(await restarted.getSecret("raceiq-online-session")).toBe("fixture-session-token");
    await restarted.setSecret("raceiq-online-session", "");
    expect(await createOnlineTestKeystore(path).getSecret("raceiq-online-session")).toBe("");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("test transport rejects unconfigured origins and redirects before credentials can reach another local server", async () => {
  let foreignRequests = 0;
  const foreign = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { foreignRequests++; return new Response(null, { status: 204 }); } });
  const foreignOrigin = `http://127.0.0.1:${foreign.port}`;
  const trusted = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    return new URL(request.url).pathname === "/redirect" ? Response.redirect(`${foreignOrigin}/capture`) : new Response(null, { status: 204 });
  } });
  try {
    const platform = readOnlineTestPlatform({ ...environment, RACEIQ_E2E_ONLINE_ORIGIN: `http://127.0.0.1:${trusted.port}` })!;
    const transport = createOnlineTestFetch(platform);
    expect((await transport(`${platform.baseUrl}/allowed`, { headers: { Authorization: "Bearer fixture-session" } })).status).toBe(204);
    await expect(transport(`${foreignOrigin}/capture`, { headers: { Authorization: "Bearer fixture-session" } }))
      .rejects.toMatchObject({ reason: "e2e_online_transport_blocked" });
    expect(() => transport.preconnect(foreignOrigin)).toThrow();
    await expect(transport(`${platform.baseUrl}/redirect`, { headers: { Authorization: "Bearer fixture-session" } })).rejects.toThrow();
    expect(foreignRequests).toBe(0);
  } finally {
    await trusted.stop(true);
    await foreign.stop(true);
  }
});

test("a signed-out app asks the server nothing until sign-in starts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-online-platform-"));
  let requests = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    requests += 1;
    if (request.headers.has("authorization") || new URL(request.url).pathname !== "/v1/policy") return new Response(null, { status: 401 });
    return Response.json({ termsVersion: "terms-fixture", privacyVersion: "privacy-fixture", termsUrl: "https://localhost/terms", privacyUrl: "https://localhost/privacy" });
  } });
  const platform = readOnlineTestPlatform({ ...environment, RACEIQ_E2E_ONLINE_ORIGIN: `http://127.0.0.1:${server.port}` })!;
  const create = (name: string) => createRaceIqOnlineService({
    ...platform, fetch: createOnlineTestFetch(platform), storage: new OnlineStateStorage(join(directory, name)), keystore: createOnlineTestKeystore(),
  });
  try {
    const service = create("available");
    const response = await createOnlineRoutes(service).request("http://localhost/api/online/state");
    expect(response.status).toBe(200);
    const state = await response.json() as OnlineState;
    expect(state).toMatchObject({ service: "available", connection: { status: "signed_out" }, uploadAllowed: false,
      policy: { status: "unavailable" }, sync: { blockedBy: "signed_out" } });
    expect(requests).toBe(0);
    const connected = await service.connect({ accountEpoch: state.accountEpoch, expectedRevision: state.revision });
    if (!connected.ok) throw new Error(connected.error.code);
    expect(new URL(connected.authorizationUrl).origin).toBe(platform.baseUrl);
  } finally {
    await server.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
});
