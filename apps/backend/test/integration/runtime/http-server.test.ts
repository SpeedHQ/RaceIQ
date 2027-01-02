import { describe, expect, test } from "bun:test";
import { request as httpRequest } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRaceIqOnlineService } from "@raceiq/online/server/service";
import { OnlineStateStorage } from "@raceiq/online/server/state-storage";
import { createOnlineRoutes } from "@raceiq/online/server/routes";
let routes: { fetch(request: Request): Response | Promise<Response> } | undefined;
import { startHttpServer } from "../../../src/runtime/http-server";
import { createHttpAccess } from "../../../src/runtime/http-access";

describe("HTTP listener access controls", () => {
  test("blocks requests before reaching APIs, Studio, or the WebSocket upgrade", async () => {
    let calls = 0;
    const password = "abcdefgh";
    const server = startHttpServer({
      port: 0,
      staticDir: null,
      devPublicDir: null,
      access: await createHttpAccess({ NODE_ENV: "production", SERVER_PASSWORD: password }),
      app: {
        fetch: () => {
          calls++;
          return new Response("allowed");
        },
      },
    });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      expect(server.hostname).toBe("0.0.0.0");
      for (const path of ["/", "/api/settings", "/studio-api"]) {
        expect((await fetch(`${base}${path}`)).status).toBe(401);
        expect((await fetch(`${base}${path}`, { headers: { origin: "https://attacker.example" } })).status).toBe(403);
      }
      // `/ws` is a public overlay read; origin checks still apply.
      expect((await fetch(`${base}/ws`, { headers: { origin: "https://attacker.example" } })).status).toBe(403);
      expect(calls).toBe(0);
      const headers = { authorization: `Basic ${Buffer.from(`raceiq:${password}`).toString("base64")}` };
      expect((await fetch(`${base}/api/status`, { headers })).status).toBe(200);
      expect(calls).toBe(1);
      await new Promise<void>((resolve, reject) => {
        const req = httpRequest(`${base}/ws`, {
          headers: {
            ...headers,
            Connection: "Upgrade",
            Upgrade: "websocket",
            "Sec-WebSocket-Version": "13",
            "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
          },
        });
        req.setTimeout(3000, () => req.destroy(new Error("WebSocket did not open")));
        req.on("upgrade", (response, socket) => {
          socket.destroy();
          if (response.statusCode === 101) resolve();
          else reject(new Error("WebSocket rejected valid credentials"));
        });
        req.on("response", (response) => {
          response.resume();
          reject(new Error(`Expected upgrade, got ${response.statusCode}`));
        });
        req.on("error", reject);
        req.end();
      });
    } finally {
      server.stop(true);
    }
  });

  test("completes cross-site Online sign-in without dashboard credentials", async () => {
    const directory = mkdtempSync(join(tmpdir(), "raceiq-callback-"));
    const previousPort = process.env.SERVER_PORT;
    let secret = "";
    let access = await createHttpAccess({ NODE_ENV: "production", SERVER_PASSWORD: "abcdefgh" });
    const server = startHttpServer({
      port: 0, staticDir: null, devPublicDir: null,
      access: { ...access, authorize: (request) => access.authorize(request) },
      app: { fetch: (request) => routes?.fetch(request) ?? new Response(null, { status: 503 }) },
    });
    try {
      process.env.SERVER_PORT = String(server.port);
      access = await createHttpAccess({
        NODE_ENV: "production", SERVER_PASSWORD: "abcdefgh", SERVER_PORT: String(server.port),
      });
      const base = `http://127.0.0.1:${server.port}`;
      const workerAnswers: Record<string, unknown> = {
        "POST /v1/auth/token": { token: "session.signature" },
        "GET /v1/me": { userId: "driver", displayName: "Driver", avatarUrl: null, invited: true, consent: { termsVersion: "1", privacyVersion: "1", acceptedAt: "2026-01-01T00:00:00.000Z" }, sharing: false, shareSetups: false, email: null, signedInWith: "discord", nameChosen: false, nextNameChangeAt: null },
        "GET /v1/policy": { termsVersion: "1", privacyVersion: "1", termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy" },
      };
      const service = createRaceIqOnlineService({
        storage: new OnlineStateStorage(directory),
        redirectUri: `${base}/api/online/auth/callback`,
        baseUrl: "https://online.example",
        keystore: { getSecret: async () => secret, setSecret: async (_key, value) => { secret = value; } },
        fetch: Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          return Response.json(workerAnswers[`${request.method} ${new URL(request.url).pathname}`]);
        }, { preconnect: fetch.preconnect }),
      });
      routes = createOnlineRoutes(service);
      const state = await service.getState();
      const started = await service.connect({ expectedRevision: state.revision, accountEpoch: state.accountEpoch });
      if (!started.ok || !started.authorizationUrl) throw new Error("Sign-in did not start");
      const signInState = new URL(started.authorizationUrl).searchParams.get("state");
      const headers = { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" };
      expect((await fetch(`${base}/api/online/state`, { headers })).status).toBe(403);
      expect((await fetch(`${base}/api/online/auth/callback`, { method: "POST", headers })).status).toBe(403);
      expect((await fetch(`${base}/api/online/auth/callback?code=single-use&state=${signInState}`, { headers: { ...headers, origin: "https://attacker.example" } })).status).toBe(403);
      expect((await service.getState()).connection.status).toBe("signing_in");
      const response = await fetch(`${base}/api/online/auth/callback?code=single-use&state=${signInState}`, { headers });
      expect(response.status).toBe(200);
      expect((await service.getState()).connection).toMatchObject({ status: "connected", account: { userId: "driver" } });
      expect(secret).toContain("session.signature");
      expect((await service.getState()).uploadAllowed).toBe(false);
      expect((await fetch(`${base}/api/online/auth/callback?code=single-use&state=${signInState}`, { headers })).status).toBe(400);
    } finally {
      server.stop(true);
      if (previousPort === undefined) delete process.env.SERVER_PORT;
      else process.env.SERVER_PORT = previousPort;
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

function upgrade(base: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${base}/ws`, {
      headers: {
        ...headers,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
    });
    req.setTimeout(3000, () => req.destroy(new Error("WebSocket handshake timed out")));
    req.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response.statusCode ?? 0);
    });
    req.on("response", (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

test("existing unprotected deployments serve dashboard, API and WebSockets at remote authorities", async () => {
  const directory = mkdtempSync(join(tmpdir(), "raceiq-access-dashboard-"));
  writeFileSync(join(directory, "index.html"), "<h1>RaceIQ dashboard fixture</h1>");
  const server = startHttpServer({
    port: 0,
    staticDir: directory,
    devPublicDir: null,
    access: await createHttpAccess({ NODE_ENV: "production" }),
    app: { fetch: () => Response.json({ ok: true }) },
  });
  try {
    expect(server.hostname).toBe("0.0.0.0");
    const base = `http://127.0.0.1:${server.port}`;
    // Real HTTP/upgrade requests with deployment Host/Origin headers. These
    // exercise proxy boundaries, not external Tailnet or Cloudflare routing.
    const cases: Record<string, string>[] = [
      { host: `localhost:${server.port}`, origin: `http://localhost:${server.port}` },
      { host: `127.0.0.1:${server.port}`, origin: "https://raceiq.example.com", "x-forwarded-host": "raceiq.example.com", "x-forwarded-proto": "https" },
      { host: `127.0.0.1:${server.port}`, origin: "https://raceiq.example.com", "sec-fetch-site": "same-origin" },
    ];
    for (const headers of cases) {
      const dashboard = await fetch(`${base}/`, { headers });
      expect(dashboard.status).toBe(200);
      expect(await dashboard.text()).toContain("RaceIQ dashboard fixture");
      expect((await fetch(`${base}/api/status`, { headers })).status).toBe(200);
      expect(await upgrade(base, headers)).toBe(101);
      const hostile = { ...headers, origin: "https://attacker.example", "sec-fetch-site": "cross-site" };
      expect((await fetch(`${base}/api/status`, { headers: hostile })).status).toBe(403);
      expect(await upgrade(base, hostile)).toBe(403);
    }
  } finally {
    server.stop(true);
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Docker healthcheck works with and without an opt-in password", async () => {
  const dockerfile = readFileSync(new URL("../../../../../Dockerfile", import.meta.url), "utf8");
  const healthcheck = dockerfile.split("\n").find((line) => line.startsWith("HEALTHCHECK "))!;
  const [, ...args] = JSON.parse(healthcheck.slice(healthcheck.indexOf("CMD ") + 4)) as string[];
  for (const password of ["", "abcdefgh"]) {
    const server = startHttpServer({
      port: 0,
      staticDir: null,
      devPublicDir: null,
      access: await createHttpAccess({ NODE_ENV: "production", SERVER_PASSWORD: password }),
      app: { fetch: () => new Response("ok") },
    });
    try {
      const check = (suppliedPassword: string) =>
        Bun.spawn([process.execPath, ...args], {
          env: { ...process.env, SERVER_PORT: String(server.port), SERVER_PASSWORD: suppliedPassword },
          stdout: "pipe",
          stderr: "pipe",
        }).exited;
      expect(await check(password)).toBe(0);
      if (password) expect(await check("wrong-password")).toBe(1);
    } finally {
      server.stop(true);
    }
  }
});
