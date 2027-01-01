import { expect, test } from "bun:test";
import { resolveOnlinePlatform, OnlinePlatformConfigurationError } from "../../../src/integrations/online-platform";

const localEnv = { NODE_ENV: "development", RACEIQ_DEV_ONLINE_ORIGIN: "http://127.0.0.1:12345" };
const developmentServer = "https://raceiq-leaderboard-dev.snazzieops.workers.dev";

test("development stays offline until a loopback or the development server is chosen", () => {
  expect(resolveOnlinePlatform({ NODE_ENV: "development" })).toEqual({ kind: "disabled" });
  for (const origin of [localEnv.RACEIQ_DEV_ONLINE_ORIGIN, "https://localhost:8443", developmentServer]) {
    expect(resolveOnlinePlatform({ ...localEnv, RACEIQ_DEV_ONLINE_ORIGIN: origin })).toMatchObject({ kind: "local", baseUrl: origin });
  }
});

test("development never reaches the live server or a look-alike address", () => {
  for (const origin of [
    "https://online.getraceiq.com", `${developmentServer}.evil`, `${developmentServer}/path`, `${developmentServer}?query`,
    developmentServer.replace("https:", "http:"), developmentServer.replace("https://", "https://user@"),
    "https://example.com", "http://localhost.evil", "http://user@localhost:1234", "http://localhost:1234/path", "http://localhost:1234?query",
    "http://localhost:1234#fragment", "http://127.0.0.1.evil:1234", "file://localhost/tmp", "not a url",
  ]) {
    expect(() => resolveOnlinePlatform({ ...localEnv, RACEIQ_DEV_ONLINE_ORIGIN: origin })).toThrow(OnlinePlatformConfigurationError);
  }
});

test("production uses the live server whatever the environment says and E2E reuses the strict test platform", () => {
  expect(resolveOnlinePlatform({ NODE_ENV: "production", RACEIQ_DEV_ONLINE_ORIGIN: "https://production.example" }))
    .toEqual({ kind: "production", baseUrl: "https://api.getraceiq.com", signInOrigin: "https://online.getraceiq.com" });
  expect(() => resolveOnlinePlatform({ NODE_ENV: "production", RACEIQ_E2E: "1" })).toThrow();
  expect(resolveOnlinePlatform({ NODE_ENV: "test", RACEIQ_E2E: "1", RACEIQ_E2E_ONLINE_ORIGIN: "http://127.0.0.1:22345" }))
    .toMatchObject({ kind: "local", baseUrl: "http://127.0.0.1:22345" });
});

test("local transport rejects nonconfigured origins and redirects; keystores are isolated", async () => {
  let foreignRequests = 0;
  const foreign = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { foreignRequests++; return new Response(null, { status: 204 }); } });
  const trusted = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    return new URL(request.url).pathname === "/redirect" ? Response.redirect(`http://127.0.0.1:${foreign.port}/capture`) : new Response(null, { status: 204 });
  } });
  try {
    const platform = resolveOnlinePlatform({ ...localEnv, RACEIQ_DEV_ONLINE_ORIGIN: `http://127.0.0.1:${trusted.port}` });
    if (platform.kind !== "local") throw new Error("Expected local platform");
    expect((await platform.fetch(`http://127.0.0.1:${trusted.port}/allowed`)).status).toBe(204);
    await expect(platform.fetch(`http://127.0.0.1:${foreign.port}/capture`)).rejects.toThrow();
    await expect(platform.fetch(`http://127.0.0.1:${trusted.port}/redirect`)).rejects.toThrow();
    expect(foreignRequests).toBe(0);
    await expect(platform.fetch("https://api.raceiq.com/capture")).rejects.toThrow();
    for (const init of [
      { method: "PUT", headers: { Authorization: "Bearer session" } }, { method: "POST" },
    ]) await expect(platform.fetch("https://storage.invalid/recording", init)).rejects.toThrow(OnlinePlatformConfigurationError);
    await expect(platform.fetch(new Request("https://storage.invalid/recording", { method: "PUT", headers: { Authorization: "Bearer session" } })))
      .rejects.toThrow(OnlinePlatformConfigurationError);
    expect(() => platform.fetch.preconnect?.("https://api.raceiq.com/capture")).toThrow();
    const first = platform.keystore;
    const second = resolveOnlinePlatform(localEnv);
    if (second.kind !== "local") throw new Error("Expected local platform");
    await first.setSecret("online", "local-token");
    expect(await second.keystore.getSecret("online")).toBe("");
    expect(() => platform.fetch.preconnect?.(`http://127.0.0.1:${foreign.port}/capture`)).toThrow();
  } finally {
    trusted.stop(true);
    foreign.stop(true);
  }
});
