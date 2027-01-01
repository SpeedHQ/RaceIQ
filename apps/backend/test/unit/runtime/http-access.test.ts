import { describe, expect, test } from "bun:test";
import { beginRequestAuthorization, createHttpAccess } from "../../../src/runtime/http-access";
import { availableInterfaces, type DashboardAuth } from "@raceiq/backend-core/runtime/dashboard-auth";

const password = "abcdefgh";
const basic = `Basic ${Buffer.from(`raceiq:${password}`).toString("base64")}`;
const local = await createHttpAccess({ NODE_ENV: "production" });
const dev = await createHttpAccess({ NODE_ENV: "development" });
const lan = await createHttpAccess({ NODE_ENV: "production", SERVER_HOST: "0.0.0.0", SERVER_PASSWORD: password, SERVER_ALLOWED_ORIGINS: "http://192.168.1.10:3117" });
const request = (path: string, headers: HeadersInit = {}) => new Request(`http://localhost:3117${path}`, { headers });
const lanInterface = availableInterfaces()[0];

describe("HTTP access policy", () => {
  test("preserves remote listeners without requiring authentication or trusted origins", async () => {
    expect(local.hostname).toBe("0.0.0.0");
    for (const hostname of ["0.0.0.0", "::", "127.0.0.1", "192.168.1.10"]) {
      expect((await createHttpAccess({ SERVER_HOST: hostname })).hostname).toBe(hostname);
    }
    await expect(createHttpAccess({ SERVER_HOST: "::", SERVER_PASSWORD: "short" })).rejects.toThrow("8");
    expect((await (await createHttpAccess({ SERVER_PASSWORD: password })).authorize(request("/")))?.status).toBe(401);
  });

  test("desktop listeners provide IPv4 loopback without dropping configured LAN hosts", async () => {
    for (const host of ["::1", "[::1]"]) {
      const access = await createHttpAccess({ RACEIQ_DESKTOP: "1", SERVER_HOST: host });
      expect(access.hosts).toEqual([host, "127.0.0.1"]);
      expect((await createHttpAccess({ SERVER_HOST: host })).hosts).toEqual([host]);
    }
    expect((await createHttpAccess({ RACEIQ_DESKTOP: "1", SERVER_HOST: "localhost" })).hosts).toEqual(["127.0.0.1"]);
    for (const host of ["127.0.0.1", "0.0.0.0", "::"]) {
      expect((await createHttpAccess({ RACEIQ_DESKTOP: "1", SERVER_HOST: host })).hosts).toEqual([host]);
    }
    const auth = {
      getNetwork: async () => ({ hosts: ["192.168.1.10", "::1"], origins: [], originsEnabled: false }),
    } as unknown as DashboardAuth;
    const localhostAuth = {
      getNetwork: async () => ({ hosts: ["192.168.1.10", "localhost", "127.0.0.1"], origins: [], originsEnabled: false }),
    } as unknown as DashboardAuth;
    expect((await createHttpAccess({ RACEIQ_DESKTOP: "1" }, localhostAuth)).hosts).toEqual(["192.168.1.10", "127.0.0.1"]);
    expect((await createHttpAccess({ RACEIQ_DESKTOP: "1" }, auth)).hosts).toEqual(["192.168.1.10", "::1", "127.0.0.1"]);
  });

  test("rejects invalid origins but permits an allowlist without a password", async () => {
    await expect(createHttpAccess({ SERVER_ALLOWED_ORIGINS: "https://example.com/path" })).rejects.toThrow();
    await expect(createHttpAccess({ SERVER_ALLOWED_ORIGINS: "https://user:pass@example.com" })).rejects.toThrow();
    await expect(createHttpAccess({ SERVER_ALLOWED_ORIGINS: "*" })).rejects.toThrow();
    await expect(createHttpAccess({ SERVER_ALLOWED_ORIGINS: "https://*.example.com" })).rejects.toThrow();
    expect(await (await createHttpAccess({ SERVER_ALLOWED_ORIGINS: "https://dashboard.example" })).authorize(request("/api/status", { origin: "https://dashboard.example" }))).toBeUndefined();
  });

  test("rejects passwords below the 8-character minimum", async () => {
    for (const hostname of ["127.0.0.1", "0.0.0.0", "::"]) {
      await expect(
        createHttpAccess({
          NODE_ENV: "production",
          SERVER_HOST: hostname,
          SERVER_PASSWORD: "a".repeat(7),
          SERVER_ALLOWED_ORIGINS: "http://192.168.1.10:3117",
        }),
      ).rejects.toThrow("SERVER_PASSWORD must contain at least 8 characters");
    }
  });

  test("allows local dashboard and non-browser clients", async () => {
    expect(await local.authorize(request("/api/status"))).toBeUndefined();
    expect(await local.authorize(request("/api/settings", { origin: "http://localhost:3117" }))).toBeUndefined();
  });

  test("rejects foreign and null origins on reads, writes, preflight and websocket requests", async () => {
    for (const method of ["GET", "PUT", "POST", "OPTIONS"]) {
      for (const origin of ["https://attacker.example", "null", "http://localhost.attacker.example:3117"]) {
        const req = new Request("http://localhost:3117/api/ai-key", { method, headers: { origin, "access-control-request-method": "PUT" } });
        expect((await dev.authorize(req))?.status).toBe(403);
      }
    }
    expect((await dev.authorize(request("/ws", { origin: "https://attacker.example" })))?.status).toBe(403);
    expect((await local.authorize(request("/api/ai-models", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" })))?.status).toBe(403);
    expect(await local.authorize(request("/", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" }))).toBeUndefined();
  });

  test("allows only the fixed Online sign-in callback without dashboard credentials", async () => {
    const access = await createHttpAccess({
      NODE_ENV: "production", SERVER_PASSWORD: password, SERVER_PORT: "4317",
      SERVER_ALLOWED_ORIGINS: "https://dashboard.example",
    });
    const headers = { host: "127.0.0.1:4317", "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" };
    const callback = `http://127.0.0.1:4317/api/online/auth/callback?code=single-use&state=opaque`;
    expect(await access.authorize(new Request(callback, { headers }))).toBeUndefined();
    for (const target of [
      callback.replace("127.0.0.1", "localhost"),
      callback.replace(":4317", ":4318"),
      callback.replace("/callback", "/callback/"),
      callback.replace("/auth/callback", "/state"),
    ]) {
      const requestHeaders = { ...headers, host: new URL(target).host };
      expect((await access.authorize(new Request(target, { headers: requestHeaders })))?.status).toBe(403);
    }
    expect((await access.authorize(new Request(callback, { method: "POST", headers })))?.status).toBe(403);
    expect((await access.authorize(new Request(callback, { headers: { ...headers, origin: "https://attacker.example" } })))?.status).toBe(403);
    expect((await access.authorize(new Request(callback, { headers: { ...headers, host: "attacker.example" } })))?.status).toBe(403);
  });

  test("accepts the LAN dashboard authority forwarded by Vite without trusting a different browser origin", async () => {
    for (const path of ["/api/status", "/ws"]) {
      const headers = { origin: "http://192.168.1.135:4051", "x-forwarded-host": "192.168.1.135:4051", "x-forwarded-proto": "http" };
      expect(await dev.authorize(request(path, headers))).toBeUndefined();
      for (const origin of ["https://attacker.example", "http://192.168.1.135:4052", "null"]) {
        expect((await dev.authorize(request(path, { ...headers, origin })))?.status).toBe(403);
      }
      const restricted = await createHttpAccess({ NODE_ENV: "development", SERVER_ALLOWED_ORIGINS: "http://localhost:3117" });
      expect((await restricted.authorize(request(path, headers)))?.status).toBe(403);
    }
  });

  test("rejects inconsistent hosts and does not grant trust from client IP headers", async () => {
    expect((await dev.authorize(request("/api/status", { host: "attacker.example:3117", "x-forwarded-host": "localhost:3117" })))?.status).toBe(403);
    expect((await dev.authorize(request("/api/status", { origin: "https://attacker.example", "x-forwarded-for": "127.0.0.1" })))?.status).toBe(403);
  });

  test("preserves same-origin LAN, Tailnet, Docker and HTTPS proxy access without configuration", async () => {
    for (const origin of [
      "http://localhost:3117",
      "http://192.168.1.10:3117",
      "http://100.101.102.103:3117",
      "http://raceiq-host.example-tailnet.ts.net:3117",
      "http://docker-host:8080",
      "https://raceiq.example.com",
    ]) {
      for (const path of ["/", "/api/status", "/ws"]) {
        expect(await local.authorize(new Request(`${origin}${path}`, { headers: { origin } }))).toBeUndefined();
        expect(await local.authorize(new Request(`${origin}${path}`))).toBeUndefined();
      }
    }
    expect(
      await local.authorize(
        new Request("http://raceiq.example.com/api/status", {
          headers: { origin: "https://raceiq.example.com" },
        }),
      ),
    ).toBeUndefined();
    expect(
      await local.authorize(
        request("/ws", {
          origin: "https://raceiq.example.com",
          "sec-fetch-site": "same-origin",
        }),
      ),
    ).toBeUndefined();
    expect(
      (
        await local.authorize(
          request("/ws", {
            origin: "https://raceiq.example.com",
            "sec-fetch-site": "same-site",
          }),
        )
      )?.status,
    ).toBe(403);
    expect(
      await local.authorize(
        request("/ws", {
          origin: "https://raceiq.example.com",
          "x-forwarded-host": "raceiq.example.com",
          "x-forwarded-proto": "https",
        }),
      ),
    ).toBeUndefined();
    for (const forwardedHost of ["raceiq.example.com, attacker.example", "user@raceiq.example.com", "raceiq.example.com/path"]) {
      expect(
        (
          await local.authorize(
            request("/ws", {
              origin: "https://raceiq.example.com",
              "x-forwarded-host": forwardedHost,
              "x-forwarded-proto": "https",
            }),
          )
        )?.status,
      ).toBe(403);
    }
    // Cross-origin scripts cannot include their custom header values in the
    // preflight. Without a trusted origin they cannot send the actual request.
    expect(
      (
        await local.authorize(
          new Request("http://localhost:3117/api/settings", {
            method: "OPTIONS",
            headers: {
              origin: "https://attacker.example",
              "access-control-request-method": "PUT",
              "access-control-request-headers": "x-forwarded-host,x-forwarded-proto",
            },
          }),
        )
      )?.status,
    ).toBe(403);
  });

  test("explicit origins replace compatibility rules and match scheme, host and port exactly", async () => {
    const origins = ["http://192.168.1.10:3117", "http://100.101.102.103:3117", "http://raceiq-host.example-tailnet.ts.net:3117", "https://raceiq.example.com"];
    for (const configuredPassword of ["", password]) {
      const policy = await createHttpAccess({ SERVER_ALLOWED_ORIGINS: ` ${origins.join(", ")}, `, SERVER_PASSWORD: configuredPassword });
      for (const origin of origins) {
        expect(await policy.authorize(request("/ws", { origin, authorization: basic }))).toBeUndefined();
        const preflight = await policy.authorize(
          new Request("http://localhost:3117/api/ai-key", {
            method: "OPTIONS",
            headers: { origin, "access-control-request-method": "PUT" },
          }),
        );
        expect(preflight?.status).toBe(204);
        expect(preflight?.headers.get("access-control-allow-origin")).toBe(origin);
      }
      for (const origin of [
        "https://100.101.102.103:3117",
        "http://100.101.102.103:3118",
        "https://raceiq.example.com:444",
        "https://raceiq.example.com.attacker.example",
        "http://unrelated.localhost:1355",
        "http://localhost:3117",
        "null",
      ]) {
        expect(
          (
            await policy.authorize(
              request("/ws", { origin, authorization: basic, "sec-fetch-site": "same-origin", "x-forwarded-host": "raceiq.example.com.attacker.example", "x-forwarded-proto": "https" }),
            )
          )?.status,
        ).toBe(403);
      }
    }
  });

  test("allows loopback Vite, Portless worktrees and Studio only in development", async () => {
    for (const origin of ["http://127.0.0.1:5173", "http://localhost:4118", "http://feature.raceiq-123.localhost:1355", "http://studio.localhost:1355"]) {
      expect(await dev.authorize(request("/studio-api", { origin }))).toBeUndefined();
      expect((await local.authorize(request("/studio-api", { origin })))?.status).toBe(403);
    }
    const remoteVite = new Request("http://192.168.1.10:3117/ws", { headers: { origin: "http://192.168.1.10:5173" } });
    expect(await dev.authorize(remoteVite)).toBeUndefined();
    expect((await local.authorize(remoteVite))?.status).toBe(403);
  });
  test.skipIf(!lanInterface)("expanded wildcard listeners trust development dashboard ports but not explicit origin overrides", async () => {
    const auth = {
      getNetwork: async () => ({ hosts: ["0.0.0.0"], origins: [], originsEnabled: true }),
    } as unknown as DashboardAuth;
    const origin = `http://${lanInterface!.address}:4118`;
    const req = request("/api/auth/login", { origin });
    const wildcard = await createHttpAccess({ NODE_ENV: "development" }, auth);
    expect(await wildcard.authorize(req)).toBeUndefined();
    const production = await createHttpAccess({ NODE_ENV: "production" }, auth);
    expect((await production.authorize(req))?.status).toBe(403);
    const explicit = await createHttpAccess({ NODE_ENV: "development", SERVER_ALLOWED_ORIGINS: "http://localhost:3117" }, auth);
    expect((await explicit.authorize(req))?.status).toBe(403);
  });

  test("requires LAN credentials even when a client spoofs a loopback Host", async () => {
    for (const path of ["/", "/api/settings", "/studio-api"]) {
      expect((await lan.authorize(request(path)))?.status).toBe(401);
      expect((await lan.authorize(request(path, { authorization: "Basic invalid" })))?.status).toBe(401);
      expect(await lan.authorize(request(path, { authorization: basic }))).toBeUndefined();
    }
    const req = new Request("http://192.168.1.10:3117/api/settings", { headers: { authorization: basic, origin: "http://192.168.1.10:3117" } });
    expect(await lan.authorize(req)).toBeUndefined();
    expect((await lan.authorize(request("/api/settings", { authorization: basic, origin: "https://attacker.example" })))?.status).toBe(403);
  });

  test("stream overlay reads need no sign-in; writes and other data still do", async () => {
    for (const path of ["/ws", "/api/overlays/displayed-layout", "/api/overlays/host", "/api/sessions", "/api/sessions/12/recap", "/api/track-outline/7", "/api/track-boundaries/7", "/api/track-sector-boundaries/7", "/api/game-data/lmu", "/api/game-data/fm-2023"]) {
      expect(await lan.authorize(request(path))).toBeUndefined();
    }
    for (const path of ["/api/settings", "/api/sessions/12", "/api/sessions/12/laps", "/api/overlays/layout", "/api/overlays/displayed-layout/extra", "/api/overlays/active-layout", "/api/overlays/presets", "/api/overlays/presets/saved", "/api/laps", "/api/game-data", "/api/game-data/unknown", "/api/game-data/..%2Flmu", "/api/game-data/lmu/extra"]) {
      expect((await lan.authorize(request(path)))?.status).toBe(401);
    }
    for (const [method, path] of [["PUT", "/api/overlays/active-layout"], ["PUT", "/api/overlays/presets/saved"], ["DELETE", "/api/overlays/presets/saved"], ["POST", "/api/overlays/host/start"], ["POST", "/api/overlays/host/editing"], ["DELETE", "/api/track-outline/7"], ["POST", "/api/game-data/lmu"], ["PUT", "/api/game-data/lmu"]] as const) {
      expect((await lan.authorize(new Request(`http://localhost:3117${path}`, { method })))?.status).toBe(401);
    }
    expect((await lan.authorize(request("/ws", { origin: "https://attacker.example" })))?.status).toBe(403);
  });

  test("the desktop app reads standings without sign-in only through its own requests on this PC", async () => {
    const signedOut = {
      getNetwork: async () => ({ hosts: ["0.0.0.0"], origins: [], originsEnabled: false }),
      status: async () => ({ pending: false, protected: true, authenticated: false }),
    } as unknown as DashboardAuth;
    const desktop = await createHttpAccess({ NODE_ENV: "production", RACEIQ_DESKTOP: "1" }, signedOut);
    const statusOf = async (method: string, path: string, origin: string | null = "http://127.0.0.1:3117", address = "127.0.0.1", headers: Record<string, string> = {}) => {
      const req = new Request(`http://127.0.0.1:3117/api/live/screen-standings/${path}`, { method, headers: { host: "127.0.0.1:3117", ...(origin && { origin }), ...headers } });
      beginRequestAuthorization(req, { port: 3117, requestIP: () => ({ address, family: "IPv4" as const, port: 50000 }) });
      return (await desktop.authorize(req))?.status ?? null;
    };
    for (const [method, path] of [["GET", "config"], ["POST", "reads"], ["PUT", "problem"], ["PUT", "edit/one"]] as const) {
      expect(await statusOf(method, path)).toBeNull();
      expect(await statusOf(method, path, null)).toBe(401);
      expect(await statusOf(method, path, undefined, "192.168.1.20")).toBe(401);
      expect(await statusOf(method, path, undefined, undefined, { "x-forwarded-for": "203.0.113.9" })).toBe(401);
    }
    for (const [method, path] of [["GET", "status"], ["POST", "edit"], ["GET", "edit/one"], ["DELETE", "edit/one"], ["PUT", "edit/one/more"], ["POST", "config"]] as const) {
      expect(await statusOf(method, path)).toBe(401);
    }
  });

  test("the desktop overlay canvas edits its layout without sign-in only from the loopback origin", async () => {
    const signedOut = {
      getNetwork: async () => ({ hosts: ["0.0.0.0"], origins: [], originsEnabled: false }),
      status: async () => ({ pending: false, protected: true, authenticated: false }),
    } as unknown as DashboardAuth;
    const desktop = await createHttpAccess({ NODE_ENV: "production", RACEIQ_DESKTOP: "1" }, signedOut);
    const listener = { port: 3117, requestIP: () => ({ address: "127.0.0.1", family: "IPv4" as const, port: 50000 }) };
    const local = (method: string, path: string, origin: string | null, peer = listener) => {
      const headers: Record<string, string> = { host: "127.0.0.1:3117" };
      if (origin) headers.origin = origin;
      const req = new Request(`http://127.0.0.1:3117${path}`, { method, headers });
      beginRequestAuthorization(req, peer);
      return desktop.authorize(req);
    };
    const layoutWrites = ["/api/overlays/active-layout", "/api/overlays/presets/saved", "/api/overlays/presets/carried-over%3Aacc"];
    for (const path of layoutWrites) expect(await local("PUT", path, "http://127.0.0.1:3117")).toBeUndefined();
    expect(await local("POST", "/api/overlays/host/editing", "http://127.0.0.1:3117")).toBeUndefined();
    for (const path of ["/api/overlays/active-layout", "/api/overlays/presets"]) expect(await local("GET", path, null)).toBeUndefined();
    // Other overlay writes, a missing Origin and LAN peers still need sign-in.
    expect((await local("POST", "/api/overlays/host/start", "http://127.0.0.1:3117"))?.status).toBe(401);
    for (const [method, path] of [["DELETE", "/api/overlays/presets/saved"], ["PUT", "/api/overlays/displayed-layout"], ["PUT", "/api/overlays/presets"], ["PUT", "/api/overlays/presets/saved/extra"]] as const) {
      expect((await local(method, path, "http://127.0.0.1:3117"))?.status).toBe(401);
    }
    for (const path of layoutWrites) expect((await local("PUT", path, null))?.status).toBe(401);
    const lanPeer = { port: 3117, requestIP: () => ({ address: "192.168.1.20", family: "IPv4" as const, port: 50000 }) };
    for (const path of layoutWrites) expect((await local("PUT", path, "http://127.0.0.1:3117", lanPeer))?.status).toBe(401);
    for (const path of ["/api/overlays/active-layout", "/api/overlays/presets"]) expect((await local("GET", path, null, lanPeer))?.status).toBe(401);
  });

  test("permits trusted credentialless preflight but not the subsequent unauthenticated write", async () => {
    const url = "http://192.168.1.10:3117/api/ai-key";
    const origin = "http://192.168.1.10:3117";
    const preflight = await lan.authorize(new Request(url, { method: "OPTIONS", headers: { origin, "access-control-request-method": "PUT" } }));
    expect(preflight?.status).toBe(204);
    expect(preflight?.headers.get("access-control-allow-origin")).toBe(origin);
    expect(preflight?.body).toBeNull();
    expect((await lan.authorize(new Request(url, { method: "PUT", headers: { origin } })))?.status).toBe(401);
  });
});

test("overlay reads stay public without counting as signed in", async () => {
  const access = await createHttpAccess({ SERVER_PASSWORD: "correct horse", SERVER_HOST: "0.0.0.0" });
  const socket = (headers: Record<string, string> = {}) => new Request("http://race.example/ws", { headers: { host: "race.example", ...headers } });
  expect(await access.authorize(socket())).toBeUndefined();
  expect(await access.isSignedIn(socket())).toBe(false);
  expect(await access.isSignedIn(socket({ authorization: `Basic ${btoa("raceiq:correct horse")}` }))).toBe(true);
  expect(await (await createHttpAccess({})).isSignedIn(socket())).toBe(true);
});
