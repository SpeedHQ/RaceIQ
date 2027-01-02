import { afterAll, describe, expect, test as bunTest } from "bun:test";
import { createClient } from "@libsql/client";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { migrations } from "@raceiq/db/migrations";
import { releaseLocalAccountOwnerSql } from "@raceiq/db/migrations";
import { DashboardAuth, setDashboardAuth, validateNetwork, type DashboardAuthOnlinePort } from "@raceiq/backend-core/runtime/dashboard-auth";
import { beginRequestAuthorization, configureHttpAccess, createHttpAccess } from "../../../src/runtime/http-access";
import { Hono } from "hono";
import { authRoutes } from "../../../src/routes/auth-routes";
import { startHttpServer } from "../../../src/runtime/http-server";
import { dashboardAccessMarkerPath } from "@raceiq/runtime-config/dashboard-access-state";
import { client as applicationDb } from "@raceiq/db";
import { createRaceIqOnlineService } from "@raceiq/online/server/service";
import { OnlineStateStorage } from "@raceiq/online/server/state-storage";
import { startFakeOnlineServer } from "@raceiq/online/dev-server";
import type { WSData } from "@raceiq/backend-core/runtime/websocket-manager";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { installDatabaseWriteAuthority, installDatabaseWriteTestHooks, withDatabaseWrite } from "@raceiq/db/write-coordination";

// The parent owns fixture files; only child processes open their databases.
// libSQL close() can leave native handles alive until process exit on Windows.
// Each case still gets its own child process and DATA_DIR; children start
// together (bounded pool) when the first case runs, and each case awaits its own.
const CHILD_POOL_SIZE = 4;
const caseNames: string[] = [];
const caseRuns = new Map<string, Promise<void>>();
let activeChildren = 0;
const waitingChildren: Array<() => void> = [];

async function acquireChildSlot() {
  if (activeChildren >= CHILD_POOL_SIZE) {
    const { promise, resolve } = Promise.withResolvers<void>();
    waitingChildren.push(resolve);
    await promise;
  } else {
    activeChildren++;
  }
}

function releaseChildSlot() {
  const next = waitingChildren.shift();
  if (next) next();
  else activeChildren--;
}

async function runIsolatedCase(name: string) {
  await acquireChildSlot();
  try {
    const directory = mkdtempSync(join(tmpdir(), "raceiq-dashboard-auth-"));
    try {
      const config = join(directory, "bunfig.toml");
      writeFileSync(config, `[test]\nroot = ${JSON.stringify(directory.replaceAll("\\", "/"))}\npreload = []\n`);
      const child = Bun.spawn([process.execPath, "test", "--timeout=30000", `--config=${config}`, import.meta.path], {
        env: {
          ...process.env,
          DATA_DIR: directory,
          RACEIQ_TEST_DATA_DIR: directory,
          RACEIQ_TEST_MODE: "1",
          DB_IN_MEMORY: "0",
          SERVER_PASSWORD: "",
          RACEIQ_AUTH_CASE: name,
          RACEIQ_AUTH_FIXTURE_DIR: directory,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      // A watchdog bounds a hung native subprocess; successful runs await exit,
      // never a fixed delay. Fake timers cannot terminate another process.
      const deadline = setTimeout(() => child.kill(), 35000);
      try {
        const [code, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        if (code !== 0) throw new Error(`Authentication scenario failed (${code}):\n${stdout}\n${stderr}`);
      } finally {
        clearTimeout(deadline);
        child.kill();
        await child.exited;
      }
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  } finally {
    releaseChildSlot();
  }
}

function startAllCases() {
  for (const name of caseNames) {
    if (caseRuns.has(name)) continue;
    const run = runIsolatedCase(name);
    // Awaited later by its own test; this only prevents an early rejection being unhandled.
    run.catch(() => {});
    caseRuns.set(name, run);
  }
}

function test(name: string, scenario: () => Promise<void>) {
  if (process.env.RACEIQ_AUTH_CASE) {
    if (process.env.RACEIQ_AUTH_CASE === name) bunTest(name, scenario);
    return;
  }
  caseNames.push(name);
  bunTest(name, async () => {
    startAllCases();
    await caseRuns.get(name);
  }, 40000);
}

if (process.env.RACEIQ_AUTH_CASE) afterAll(() => applicationDb.close());

async function recoverPassword(path: string, password: string) {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "../../support/runtime/reset-dashboard-password.ts")], {
    env: {
      ...process.env,
      DATA_DIR: dirname(path),
      RACEIQ_TEST_MODE: "0",
      SERVER_PASSWORD: "",
      RACEIQ_AUTH_RECOVERY_PASSWORD: password,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  // Bound a hung command process; completion itself is signaled by child.exited.
  const deadline = setTimeout(() => child.kill(), 10000);
  try {
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (code !== 0) throw new Error(`Password recovery command failed (${code}):\n${stdout}\n${stderr}`);
  } finally {
    clearTimeout(deadline);
    child.kill();
    await child.exited;
  }
}

async function fixture(env: NodeJS.ProcessEnv = {}, online?: DashboardAuthOnlinePort) {
  const directory = mkdtempSync(join(process.env.RACEIQ_AUTH_FIXTURE_DIR!, "fixture-"));
  const path = join(directory, "app.db");
  const db = createClient({ url: `file:${path}` });
  try {
    await db.execute("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
    for (const migration of migrations) {
      const applied = await db.execute({ sql: "SELECT name FROM schema_migrations WHERE version = ?", args: [migration.version] });
      if (applied.rows.length) {
        if (applied.rows[0]!.name !== migration.name) throw new Error(`Migration history conflict at version ${migration.version}`);
        continue;
      }
      await db.execute("PRAGMA foreign_keys = OFF");
      const tx = await db.transaction("write");
      try {
        for (const sql of migration.sql) {
          try {
            await tx.execute(sql);
          } catch (error) {
            if (!(error instanceof Error) || !error.message.includes("duplicate column name")) throw error;
          }
        }
        await tx.execute({ sql: "INSERT INTO schema_migrations (version,name) VALUES (?,?)", args: [migration.version, migration.name] });
        await tx.commit();
      } catch (error) {
        await tx.rollback();
        throw error;
      } finally {
        await db.execute("PRAGMA foreign_keys = ON");
      }
    }
    await db.execute("INSERT OR IGNORE INTO local_account_owner (id, online_user_id) VALUES (1, NULL)");
    const auth = await DashboardAuth.create(db, path, env, false, db, online);
    return { auth, db, path, close: async () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}
const request = (path = "/api/laps", headers: HeadersInit = {}, method = "GET") => new Request(`http://localhost:3117${path}`, { headers, method });
const cookieRequest = (cookie: string, headers: HeadersInit = {}, method = "GET") => request("/api/laps", { cookie: cookie.split(";")[0], ...headers }, method);
// DOM types hide Bun's documented custom-header overload of the global client.
const BunWebSocket = globalThis.WebSocket as unknown as { new (url: string, options: { headers: HeadersInit }): WebSocket };

describe("persistent dashboard authentication", () => {
  test("an existing Online owner selects Discord protection without authenticating a browser", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(false);
      await f.db.execute("DELETE FROM dashboard_auth_method WHERE id = 1");
      await f.db.execute("UPDATE local_account_owner SET online_user_id = 'verified-user' WHERE id = 1");
      const state = await f.auth.status(request());
      expect(state.method).toBe("discord");
      expect(state.protected).toBe(true);
      expect(state.authenticated).toBe(false);
      expect(state.csrf).toBeNull();
      await expect(f.auth.login("abcdefgh", request())).rejects.toMatchObject({ code: "discord_login_required" });
    } finally {
      await f.close();
    }
  });
  test("explicit setup auth choice persists across owner claim and restart", async () => {
    for (const [password, expected] of [[null, "none"], ["abcdefgh", "password"]] as const) {
      const f = await fixture();
      try {
        await f.auth.initialize(false);
        await f.auth.setup(password, true);
        await f.db.execute("UPDATE local_account_owner SET online_user_id = 'claimed-user' WHERE id = 1");
        const restartedDb = createClient({ url: `file:${f.path}` });
        try {
          const restarted = await DashboardAuth.create(restartedDb, f.path, {});
          expect((await restarted.status(request())).method).toBe(expected);
          expect((await restartedDb.execute("SELECT method FROM dashboard_auth_method WHERE id = 1")).rows[0]?.method).toBe(expected);
        } finally {
          await restartedDb.close();
        }
      } finally {
        await f.close();
      }
    }
  });
  test("development Discord start reports missing local Online configuration before creating flow", async () => {
    const f = await fixture();
    const keys = ["NODE_ENV", "RACEIQ_E2E", "RACEIQ_DEV_ONLINE_ORIGIN"] as const;
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    try {
      for (const key of keys) delete process.env[key];
      process.env.NODE_ENV = "development";
      await f.auth.initialize(false);
      setDashboardAuth(f.auth);
      await configureHttpAccess(f.auth, 3117);
      const app = new Hono().route("/", authRoutes);
      const response = await app.fetch(new Request("http://localhost:3117/api/auth/discord/start", {
        method: "POST",
        headers: { origin: "http://localhost:3117", "content-type": "application/json" },
        body: "{}",
      }));
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "development_online_unconfigured" });
      expect(response.headers.get("set-cookie")).toBeNull();
    } finally {
      for (const key of keys) {
        const value = previous[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await f.close();
    }
  });
  test("Discord protection without a known owner is only claimed from this PC or an open session", async () => {
    let callbackId = "", userId = "verified-user", begun = 0, canceled = 0;
    const online: DashboardAuthOnlinePort = {
      beginDashboardSignIn: async ({ callbackUrl }) => {
        begun++;
        callbackId = new URL(callbackUrl).searchParams.get("flow")!;
        return { attemptId: crypto.randomUUID(), authorizationUrl: "https://discord.example/oauth", expiresAt: Date.now() + 60_000 };
      },
      completeDashboardSignIn: async () => ({ userId }),
      consumeDashboardSignIn: async () => ({ userId }),
      cancelDashboardSignIn: async () => { canceled++; },
    };
    const f = await fixture({}, online);
    const origin = "http://127.0.0.1:3117", callbackUrl = `${origin}/api/auth/discord/callback`;
    const begin = async (options: { local?: boolean; request?: Request } = {}) => {
      const flow = crypto.randomUUID();
      await f.auth.beginDiscordSignIn({ callbackUrl, flow, origin, request: options.request ?? request(), local: options.local });
      return flow;
    };
    const setOwner = (owner: string) => f.db.execute({ sql: "UPDATE local_account_owner SET online_user_id = ? WHERE id = 1", args: [owner] });
    const owner = async () => (await f.db.execute("SELECT online_user_id FROM local_account_owner WHERE id = 1")).rows[0]?.online_user_id;
    try {
      await f.auth.initialize(false);
      await f.auth.setup(null, true);
      await f.db.execute("INSERT INTO dashboard_auth_method (id,method) VALUES (1,'discord') ON CONFLICT(id) DO UPDATE SET method='discord'");
      const refused = { code: "sign_in_on_pc_first", status: 403 };

      await expect(begin()).rejects.toMatchObject(refused);
      expect(begun).toBe(0);

      await setOwner("verified-user");
      await begin();
      for (const statement of releaseLocalAccountOwnerSql) await f.db.execute(statement);
      await expect(f.auth.completeDiscordSignIn(callbackId, callbackUrl)).rejects.toMatchObject(refused);
      expect(canceled).toBe(1);

      const localFlow = await begin({ local: true });
      await f.auth.completeDiscordSignIn(callbackId, callbackUrl);
      await expect(f.auth.finishDiscordSignIn(localFlow, request())).rejects.toMatchObject(refused);
      expect(await owner()).toBeNull();

      const session = await f.auth.issueSession(request());
      const cookie = session.cookie.split(";")[0]!;
      await expect(begin({ request: request("/api/auth/discord/start", { cookie }) })).rejects.toMatchObject({ status: 403 });
      const signedIn = request("/api/auth/discord/start", { cookie, "x-raceiq-csrf": session.csrf });
      await f.auth.cancelDiscordSignIn(await begin({ request: signedIn }));

      const claiming = await begin({ local: true });
      await f.auth.completeDiscordSignIn(callbackId, callbackUrl);
      expect(await f.auth.finishDiscordSignIn(claiming, request(), true)).toMatchObject({ cookie: expect.any(String) });
      expect(await owner()).toBe("verified-user");

      const remote = await begin();
      await f.auth.completeDiscordSignIn(callbackId, callbackUrl);
      expect(await f.auth.finishDiscordSignIn(remote, request())).toMatchObject({ cookie: expect.any(String) });
      userId = "someone-else";
      await begin();
      await expect(f.auth.completeDiscordSignIn(callbackId, callbackUrl)).rejects.toMatchObject({ code: "wrong_account" });
      expect(await owner()).toBe("verified-user");
    } finally {
      await f.close();
    }
  });
  test("a new Discord account takes over this PC only when the server confirms that the owner is gone", async () => {
    for (const { ownerExists, accountCheckFails, local, refusal } of [
      { ownerExists: false, accountCheckFails: false, local: true, refusal: null },
      { ownerExists: false, accountCheckFails: false, local: false, refusal: "sign_in_on_pc_first" },
      { ownerExists: true, accountCheckFails: false, local: true, refusal: "wrong_account" },
      { ownerExists: false, accountCheckFails: true, local: true, refusal: "wrong_account" },
    ]) {
      const server = await startFakeOnlineServer();
      const secrets = new Map<string, string>();
      const readOwner = async () => (await f.db.execute("SELECT online_user_id FROM local_account_owner WHERE id = 1")).rows[0]?.online_user_id as string | null;
      const service = createRaceIqOnlineService({
        baseUrl: server.origin,
        storage: new OnlineStateStorage(mkdtempSync(join(process.env.RACEIQ_AUTH_FIXTURE_DIR!, "online-"))),
        keystore: { getSecret: async (key) => secrets.get(key) ?? "", setSecret: async (key, value) => { secrets.set(key, value); } },
        getAccountOwner: readOwner,
        onAccountDeleted: async () => { for (const statement of releaseLocalAccountOwnerSql) await f.db.execute(statement); },
      });
      const f = await fixture({}, service);
      const origin = "http://127.0.0.1:3117";
      const answerOf = async (authorizationUrl: string) => (await fetch(authorizationUrl, { redirect: "manual" })).headers.get("location")!;
      try {
        await f.auth.initialize(false);
        await f.auth.setup(null, true);
        if (ownerExists) {
          server.control({ userId: "old-owner" });
          const earlier = await service.beginDashboardSignIn({ callbackUrl: `${origin}/api/auth/discord/callback` });
          await service.completeDashboardSignIn({ attemptId: earlier.attemptId, callbackUrl: await answerOf(earlier.authorizationUrl) });
        }
        await f.db.execute("INSERT INTO dashboard_auth_method (id,method) VALUES (1,'discord') ON CONFLICT(id) DO UPDATE SET method='discord'");
        await f.db.execute("UPDATE local_account_owner SET online_user_id = 'old-owner' WHERE id = 1");
        server.control({ userId: "new-owner", accountCheckFails });
        const flow = crypto.randomUUID();
        const { authorizationUrl } = await f.auth.beginDiscordSignIn({ callbackUrl: `${origin}/api/auth/discord/callback`, flow, origin, request: request(), local });
        const callbackUrl = await answerOf(authorizationUrl);
        const completing = f.auth.completeDiscordSignIn(new URL(callbackUrl).searchParams.get("flow")!, callbackUrl);
        if (refusal) {
          await expect(completing).rejects.toMatchObject({ code: refusal });
          expect(await readOwner()).toBe(refusal === "wrong_account" ? "old-owner" : null);
          expect(await f.auth.finishDiscordSignIn(flow, request(), local).catch(({ code }: { code: string }) => code)).toBe("invalid_flow");
        } else {
          await completing;
          expect(await f.auth.finishDiscordSignIn(flow, request(), local)).toMatchObject({ cookie: expect.any(String) });
          expect(await readOwner()).toBe("new-owner");
        }
        expect((await f.auth.status(request())).method).toBe("discord");
      } finally {
        await f.close();
        await server.close();
      }
    }
  });
  test("the Discord start route only trusts a direct request from this PC and returns to 127.0.0.1", async () => {
    const begun: string[] = [];
    const f = await fixture({}, {
      beginDashboardSignIn: async ({ callbackUrl }) => {
        begun.push(callbackUrl);
        return { attemptId: crypto.randomUUID(), authorizationUrl: "https://discord.example/oauth", expiresAt: Date.now() + 60_000 };
      },
      completeDashboardSignIn: async () => ({ userId: "verified-user" }),
      consumeDashboardSignIn: async () => ({ userId: "verified-user" }),
      cancelDashboardSignIn: async () => {},
    });
    const keys = ["NODE_ENV", "RACEIQ_E2E", "RACEIQ_DEV_ONLINE_ORIGIN"] as const;
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    try {
      delete process.env.RACEIQ_E2E;
      process.env.NODE_ENV = "development";
      process.env.RACEIQ_DEV_ONLINE_ORIGIN = "http://127.0.0.1:12345";
      await f.auth.initialize(false);
      await f.auth.setup(null, true);
      await f.db.execute("INSERT INTO dashboard_auth_method (id,method) VALUES (1,'discord') ON CONFLICT(id) DO UPDATE SET method='discord'");
      setDashboardAuth(f.auth);
      await configureHttpAccess(f.auth, 3117);
      const app = new Hono().route("/", authRoutes);
      const start = async (host: string, peer: string, body = {}) => {
        const origin = `http://${host}`;
        const incoming = new Request(`${origin}/api/auth/discord/start`, { method: "POST", headers: { host, origin, "content-type": "application/json" }, body: JSON.stringify(body) });
        beginRequestAuthorization(incoming, { port: 3117, requestIP: () => ({ address: peer, family: "IPv4", port: 50_000 }) });
        return app.fetch(incoming);
      };
      const refused = await start("127.0.0.1:3117", "192.168.1.20");
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: "sign_in_on_pc_first" });
      expect((await start("127.0.0.1:3117", "127.0.0.1")).status).toBe(200);
      await f.db.execute("UPDATE local_account_owner SET online_user_id = 'verified-user' WHERE id = 1");
      expect((await start("localhost:3117", "127.0.0.1")).status).toBe(200);
      expect(begun.map((url) => new URL(url).origin)).toEqual(["http://127.0.0.1:3117", "http://127.0.0.1:3117"]);
      const inBrowser = await app.request(`${begun.at(-1)}&code=c&state=s`);
      expect([inBrowser.status, inBrowser.headers.get("location")]).toEqual([302, "http://localhost:3117/login?discord=complete"]);
      expect((await start("127.0.0.1:3117", "127.0.0.1", { desktop: true })).status).toBe(200);
      const besideDesktopApp = await app.request(`${begun.at(-1)}&code=c&state=s`);
      expect(besideDesktopApp.status).toBe(200);
      expect(await besideDesktopApp.text()).toContain("Return to RaceIQ");
      const remote = await start("192.168.1.10:3117", "192.168.1.20");
      expect(remote.status).toBe(409);
      expect(await remote.json()).toEqual({ error: "discord_local_only" });
    } finally {
      for (const key of keys) {
        const value = previous[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await f.close();
    }
  });
  test("password-protected Discord linking requires same-browser session and CSRF through finish", async () => {
    let consumed = false, callbackId = "";
    const online: DashboardAuthOnlinePort = {
      beginDashboardSignIn: async ({ callbackUrl }) => {
        callbackId = new URL(callbackUrl).searchParams.get("flow")!;
        return { attemptId: "worker", authorizationUrl: "https://discord.example/oauth", expiresAt: Date.now() + 60_000 };
      },
      completeDashboardSignIn: async () => ({ userId: "verified-user" }),
      consumeDashboardSignIn: async () => { consumed = true; return { userId: "verified-user" }; },
      cancelDashboardSignIn: async () => {},
    };
    const f = await fixture({}, online);
    try {
      await f.auth.initialize(false);
      await f.auth.setup("abcdefgh", true);
      await expect(f.auth.beginDiscordSignIn({ callbackUrl: "http://localhost:3117/api/auth/discord/callback", flow: crypto.randomUUID(), origin: "http://localhost:3117", request: request() })).rejects.toMatchObject({ code: "authentication_required" });
      const session = await f.auth.issueSession(request());
      const token = session.cookie.split(";")[0]!;
      const csrfRequest = new Request("http://localhost:3117/api/auth/discord/start", { headers: { cookie: token, "x-raceiq-csrf": session.csrf } });
      const flow = crypto.randomUUID();
      await f.auth.beginDiscordSignIn({ callbackUrl: "http://localhost:3117/api/auth/discord/callback", flow, origin: "http://localhost:3117", request: csrfRequest });
      await f.auth.completeDiscordSignIn(callbackId, "http://localhost:3117/api/auth/discord/callback");
      await f.auth.logout(new Request("http://localhost:3117/", { headers: { cookie: token } }));
      await expect(f.auth.finishDiscordSignIn(flow, new Request("http://localhost:3117/api/auth/discord/finish", { headers: { cookie: token, "x-raceiq-csrf": session.csrf } }))).rejects.toMatchObject({ code: "authentication_required" });
      expect(consumed).toBe(false);
      const owner = await f.db.execute("SELECT online_user_id FROM local_account_owner WHERE id = 1");
      expect(owner.rows[0]?.online_user_id).toBeNull();
    } finally {
      await f.close();
    }
  });
  test("Discord callback replay, wrong owner, cancellation and restart fail closed", async () => {
    let userId = "wrong-user", callbackId = "", canceled = 0;
    const online: DashboardAuthOnlinePort = {
      beginDashboardSignIn: async ({ callbackUrl }) => {
        callbackId = new URL(callbackUrl).searchParams.get("flow")!;
        return { attemptId: crypto.randomUUID(), authorizationUrl: "https://discord.example/oauth", expiresAt: Date.now() + 60_000 };
      },
      completeDashboardSignIn: async () => ({ userId }),
      consumeDashboardSignIn: async () => ({ userId }),
      cancelDashboardSignIn: async () => { canceled++; },
    };
    const f = await fixture({}, online);
    try {
      await f.auth.initialize(false);
      await f.db.execute("UPDATE local_account_owner SET online_user_id = 'verified-user' WHERE id = 1");
      const flow = crypto.randomUUID();
      await f.auth.beginDiscordSignIn({ callbackUrl: "http://localhost:3117/api/auth/discord/callback", flow, origin: "http://localhost:3117", request: request() });
      await expect(f.auth.completeDiscordSignIn(callbackId, "http://localhost:3117/api/auth/discord/callback")).rejects.toMatchObject({ code: "wrong_account" });
      expect(canceled).toBe(1);
      userId = "verified-user";
      const canceledFlow = crypto.randomUUID();
      await f.auth.beginDiscordSignIn({ callbackUrl: "http://localhost:3117/api/auth/discord/callback", flow: canceledFlow, origin: "http://localhost:3117", request: request() });
      await f.auth.completeDiscordSignIn(callbackId, "http://localhost:3117/api/auth/discord/callback");
      await expect(f.auth.completeDiscordSignIn(callbackId, "http://localhost:3117/api/auth/discord/callback")).rejects.toMatchObject({ code: "invalid_completion" });
      await f.auth.cancelDiscordSignIn(canceledFlow);
      await expect(f.auth.finishDiscordSignIn(canceledFlow, request())).rejects.toMatchObject({ code: "invalid_flow" });
      const restarted = await DashboardAuth.create(f.db, f.path, {}, false, f.db, online);
      await expect(restarted.finishDiscordSignIn(canceledFlow, request())).rejects.toMatchObject({ code: "invalid_flow" });
    } finally {
      await f.close();
    }
  });
  test("queued Discord finishes cannot claim ownership after cancellation or expiry", async () => {
    for (const action of ["cancel", "expire"] as const) {
      let callbackId = "", consumed = false;
      const online: DashboardAuthOnlinePort = {
        beginDashboardSignIn: async ({ callbackUrl }) => {
          callbackId = new URL(callbackUrl).searchParams.get("flow")!;
          return { attemptId: crypto.randomUUID(), authorizationUrl: "https://discord.example/oauth", expiresAt: Date.now() + 600_000 };
        },
        completeDashboardSignIn: async () => ({ userId: "verified-user" }),
        consumeDashboardSignIn: async () => { consumed = true; return { userId: "verified-user" }; },
        cancelDashboardSignIn: async () => {},
      };
      const f = await fixture({}, online);
      const stop = installDatabaseWriteAuthority();
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), queued = Promise.withResolvers<void>();
      const restoreHook = installDatabaseWriteTestHooks({ waiting: () => queued.resolve() });
      const originalNow = Date.now;
      let lease: Promise<unknown> | undefined;
      try {
        await f.auth.initialize(false);
        const flow = crypto.randomUUID();
        const started = await f.auth.beginDiscordSignIn({ callbackUrl: "http://localhost:3117/api/auth/discord/callback", flow, origin: "http://localhost:3117", request: request() });
        await f.auth.completeDiscordSignIn(callbackId, "http://localhost:3117/api/auth/discord/callback");
        lease = withDatabaseWrite(async () => { entered.resolve(); await release.promise; });
        await entered.promise;
        const finished = f.auth.finishDiscordSignIn(flow, request()).then(
          () => ({ resolved: true }),
          (error: unknown) => ({ error }),
        );
        await queued.promise;
        await expect(f.auth.finishDiscordSignIn(flow, request())).rejects.toMatchObject({ code: "flow_in_progress" });
        if (action === "cancel") await f.auth.cancelDiscordSignIn(flow);
        else Date.now = () => started.expiresAt + 1;
        release.resolve();
        await lease;
        expect(await finished).toMatchObject({ error: { code: "invalid_flow" } });
        Date.now = originalNow;
        expect(consumed).toBe(false);
        expect((await f.db.execute("SELECT online_user_id FROM local_account_owner WHERE id = 1")).rows[0]?.online_user_id).toBeNull();
        expect((await f.db.execute("SELECT method FROM dashboard_auth_method")).rows).toHaveLength(0);
        expect((await f.db.execute("SELECT token_hash FROM dashboard_sessions")).rows).toHaveLength(0);
        expect(await f.auth.status(request())).toMatchObject({ pending: true, authenticated: false, method: null });
      } finally {
        Date.now = originalNow;
        release.resolve();
        await lease;
        restoreHook();
        await stop();
        await f.close();
      }
    }
  });
  test("Discord callback binds SDK completion to stored origin and commits protection before worker adoption", async () => {
    const beginUrls: string[] = [], completionUrls: string[] = [], workerIds: string[] = [];
    let sequence = 0;
    let fixturePath = "";
    let f: Awaited<ReturnType<typeof fixture>>;
    const online: DashboardAuthOnlinePort = {
      beginDashboardSignIn: async ({ callbackUrl }) => {
        beginUrls.push(callbackUrl);
        const attemptId = `worker-attempt-${++sequence}`;
        workerIds.push(attemptId);
        return { attemptId, authorizationUrl: "https://discord.example/oauth", expiresAt: Date.now() + 60_000 };
      },
      completeDashboardSignIn: async ({ attemptId, callbackUrl }) => {
        expect(attemptId).toBe(workerIds[sequence - 1]);
        completionUrls.push(callbackUrl);
        return { userId: "verified-user" };
      },
      consumeDashboardSignIn: async ({ attemptId }) => {
        expect(attemptId).toBe(workerIds[sequence - 1]);
        const probe = createClient({ url: `file:${fixturePath}` });
        try {
          const owner = await probe.execute("SELECT online_user_id FROM local_account_owner WHERE id = 1");
          const method = await probe.execute("SELECT method FROM dashboard_auth_method WHERE id = 1");
          expect(owner.rows[0]?.online_user_id).toBe("verified-user");
          expect(method.rows[0]?.method).toBe("discord");
          await withDatabaseWrite(() => probe.execute("UPDATE dashboard_auth_method SET method = 'discord' WHERE id = 1"));
        } finally {
          await probe.close();
        }
        return { userId: "verified-user" };
      },
      cancelDashboardSignIn: async () => {},
    };
    f = await fixture({}, online);
    fixturePath = f.path;
    try {
      await f.auth.initialize(false);
      setDashboardAuth(f.auth);
      const app = new Hono().route("/", authRoutes);
      const origin = "http://raceiq.localhost:1355";
      for (const proxied of [false, true]) {
        const flow = crypto.randomUUID();
        await f.auth.beginDiscordSignIn({ callbackUrl: `${origin}/api/auth/discord/callback`, flow, origin, request: request("/api/auth/discord/start", { origin }, "POST") });
        const callbackId = new URL(beginUrls.at(-1)!).searchParams.get("flow")!;
        const callbackPath = `/api/auth/discord/callback?flow=${callbackId}&code=provider-code&state=provider-state`;
        const callbackUrl = proxied ? `http://localhost:3117${callbackPath}` : `${origin}${callbackPath}`;
        const callback = await app.fetch(new Request(callbackUrl, {
          headers: proxied ? { "x-forwarded-host": "raceiq.localhost:1355", "x-forwarded-proto": "http" } : {},
        }));
        expect(callback.status).toBe(302);
        expect(callback.headers.get("location")).toBe(`${origin}/login?discord=complete`);
        const finish = await app.fetch(new Request("http://localhost:3117/api/auth/discord/finish", {
          method: "POST",
          headers: { "content-type": "application/json", cookie: `raceiq_discord_flow=${flow}` },
          body: "{}",
        }));
        expect(finish.status).toBe(200);
        expect(await finish.json()).toEqual({ status: "complete" });
        const sessionCookie = finish.headers.get("set-cookie")!.split(";")[0]!;
        const session = await f.auth.status(new Request("http://localhost:3117/api/auth/status", { headers: { cookie: sessionCookie } }));
        expect(session.authenticated).toBe(true);
      }
    } finally {
      await f.close();
    }
  });
  test("configured state cannot revert to first-run setup; markers contain no credentials", async () => {
    for (const password of ["abcdefgh", null]) {
      const f = await fixture();
      try {
        await f.auth.initialize(false);
        expect(existsSync(dashboardAccessMarkerPath(f.path))).toBe(false);
        await f.auth.setup(password, true);
        expect(existsSync(dashboardAccessMarkerPath(f.path))).toBe(true);
        await f.db.execute("UPDATE dashboard_access SET mode = 'pending', password_hash = NULL, network_json = NULL");
        await expect(DashboardAuth.create(f.db, f.path, {})).rejects.toThrow("Previously configured");
        await expect(f.auth.setup(null, true)).rejects.toThrow("Previously configured");
      } finally {
        await f.close();
      }
    }
  });
  test("existing configured drafts gain a marker, and corrupt markers fail closed", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(true);
      await f.auth.setup(null, true);
      rmSync(dashboardAccessMarkerPath(f.path));
      await DashboardAuth.create(f.db, f.path, {});
      expect(existsSync(dashboardAccessMarkerPath(f.path))).toBe(true);
      writeFileSync(dashboardAccessMarkerPath(f.path), "corrupt");
      await expect(DashboardAuth.create(f.db, f.path, {})).rejects.toThrow("marker is corrupt");
    } finally {
      await f.close();
    }
  });
  test("saved browser domains preserve localhost access on upgraded wildcard listeners", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(true);
      await f.auth.setup("abcdefgh", false);
      await f.db.execute({ sql: "UPDATE dashboard_access SET network_json = ? WHERE id = 1", args: [JSON.stringify({ hosts: ["0.0.0.0"], origins: ["http://raceiq.tailnet.ts.net:3117"], originsEnabled: true })] });
      const policy = await createHttpAccess({ NODE_ENV: "production" }, f.auth);
      const session = await f.auth.login("abcdefgh", request());
      const cookie = session.cookie.split(";")[0];
      for (const origin of ["http://localhost:3117", "http://127.0.0.1:3117", "http://raceiq.tailnet.ts.net:3117"]) {
        expect(await policy.authorize(new Request(`${origin}/`))).toBeUndefined();
        for (const path of ["/api/laps", "/api/settings"]) {
          expect((await policy.authorize(new Request(`${origin}${path}`, { headers: { origin } })))?.status).toBe(401);
          expect(await policy.authorize(new Request(`${origin}${path}`, { headers: { origin, cookie } }))).toBeUndefined();
        }
      }
      expect((await policy.authorize(request("/ws", { origin: "http://untrusted.example", cookie })))?.status).toBe(403);
      expect((await policy.authorize(new Request("http://untrusted.example:3117/")))?.status).toBe(403);
      const restricted = await createHttpAccess({ NODE_ENV: "production", SERVER_ALLOWED_ORIGINS: "http://raceiq.tailnet.ts.net:3117" }, f.auth);
      expect((await restricted.authorize(request("/")))?.status).toBe(403);
    } finally {
      await f.close();
    }
  });
  test("development LAN dashboard origins follow bound addresses without bypassing authentication or explicit allowlists", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(true);
      await f.auth.setup("abcdefgh", false);
      // Use a documentation-only IP without changing real network bindings.
      await f.db.execute({ sql: "UPDATE dashboard_access SET network_json = ? WHERE id = 1", args: [JSON.stringify({ hosts: ["127.0.0.1", "192.0.2.15"], origins: [], originsEnabled: true })] });
      const policy = await createHttpAccess({ NODE_ENV: "development" }, f.auth);
      const session = await f.auth.login("abcdefgh", request());
      for (const path of ["/api/laps", "/api/settings"]) {
        const url = `http://localhost:3117${path}`;
        const origin = "http://192.0.2.15:4118";
        expect((await policy.authorize(new Request(url, { headers: { origin } })))?.status).toBe(401);
        expect(await policy.authorize(new Request(url, { headers: { origin, cookie: session.cookie.split(";")[0] } }))).toBeUndefined();
        for (const rejected of ["http://192.0.2.16:4118", "http://192.0.2.15.attacker.example:4118", "null"]) {
          expect((await policy.authorize(new Request(url, { headers: { origin: rejected, cookie: session.cookie.split(";")[0] } })))?.status).toBe(403);
        }
        for (const env of [{ NODE_ENV: "production" }, { NODE_ENV: "development", SERVER_ALLOWED_ORIGINS: "http://192.0.2.15:3117" }]) {
          expect((await (await createHttpAccess(env, f.auth)).authorize(new Request(url, { headers: { origin, cookie: session.cookie.split(";")[0] } })))?.status).toBe(403);
        }
      }
      expect((await policy.authorize(cookieRequest(session.cookie, { origin: "http://192.0.2.15:4118" }, "PUT")))?.status).toBe(403);
      expect(await policy.authorize(cookieRequest(session.cookie, { origin: "http://192.0.2.15:4118", "x-raceiq-csrf": session.csrf }, "PUT"))).toBeUndefined();
    } finally {
      await f.close();
    }
  });
  test("migration preserves the earlier auth draft and does not reopen setup if its configured state was lost", async () => {
    const f = await fixture();
    try {
      await f.db.execute({ sql: "INSERT OR REPLACE INTO schema_migrations (version, name) VALUES (63, ?)", args: ["persist dashboard access and login sessions"] });
      await f.auth.initialize(false);
      await f.auth.setup("abcdefgh", false);
      const session = await f.auth.login("abcdefgh", request());
      const migration = migrations.find((value) => value.name === "persist dashboard access and login sessions")!;
      for (const sql of migration.sql) await f.db.execute(sql);
      expect(await f.auth.isProtected()).toBe(true);
      expect((await f.auth.session(cookieRequest(session.cookie)))?.csrf).toBe(session.csrf);
      await f.db.execute("DROP TABLE dashboard_access");
      for (const sql of migration.sql) await f.db.execute(sql);
      await expect(DashboardAuth.create(f.db, f.path, {})).rejects.toThrow("missing or corrupt");
    } finally {
      await f.close();
    }
  });
  test("password recovery rejects old HTTP sessions; the overlay WebSocket opens without signing in", async () => {
    const f = await fixture();
    let server: Bun.Server<WSData> | undefined;
    let socket: WebSocket | undefined;
    try {
      await f.auth.initialize(true);
      await f.auth.setup("abcdefgh", false);
      const access = await createHttpAccess({ NODE_ENV: "production" }, f.auth);
      server = startHttpServer({
        app: { fetch: () => Response.json({ ok: true }) },
        port: 0,
        staticDir: null,
        devPublicDir: null,
        access: { ...access, hostname: "127.0.0.1" },
      });
      const url = `http://127.0.0.1:${server.port}`;
      expect((await fetch(`${url}/api/status`)).status).toBe(401);
      const session = await f.auth.login("abcdefgh", new Request(url));
      const headers = { cookie: session.cookie.split(";")[0] };
      expect((await fetch(`${url}/api/status`, { headers })).status).toBe(200);
      await recoverPassword(f.path, "ijklmnop");
      expect((await fetch(`${url}/api/status`, { headers })).status).toBe(401);
      // Stream overlays (OBS browser sources) read live telemetry without a session.
      socket = new WebSocket(`${url.replace("http:", "ws:")}/ws`);
      const opened = Promise.withResolvers<void>();
      socket.onopen = () => opened.resolve();
      socket.onerror = () => opened.reject(new Error("Overlay WebSocket did not open without a session"));
      await opened.promise;
    } finally {
      socket?.close();
      await server?.stop(true);
      await f.close();
    }
  });
  test("HTTP setup/login/password/logout routes enforce state and CSRF without returning credentials", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(false);
      setDashboardAuth(f.auth);
      const policy = await createHttpAccess({ NODE_ENV: "production" }, f.auth);
      const app = new Hono()
        .use("/*", async (c, next) => {
          const denied = await policy.authorize(c.req.raw);
          if (denied) return denied;
          await next();
        })
        .route("/", authRoutes);
      const post = (path: string, body: unknown, headers: Record<string, string> = {}, method = "POST") =>
        app.fetch(
          new Request(`http://localhost:3117/api/auth/${path}`, { method, headers: { "content-type": "application/json", origin: "http://localhost:3117", ...headers }, body: JSON.stringify(body) }),
        );
      expect((await post("setup", { password: "short", exposureConfirmed: false })).status).toBe(400);
      const setup = await post("setup", { password: "abcdefgh", exposureConfirmed: false, language: "es" });
      expect(setup.status).toBe(200);
      const cookie = setup.headers.get("set-cookie")!.split(";")[0];
      const status = await app.fetch(new Request("http://localhost:3117/api/auth/status", { headers: { cookie } }));
      const state = (await status.json()) as { csrf: string; language: string; method: string | null; protected: boolean };
      expect(state.language).toBe("es");
      expect(state.method).toBe("password");
      expect(state.protected).toBe(true);
      expect(JSON.stringify(state)).not.toContain("password_hash");
      expect((await post("setup", { password: null, exposureConfirmed: true })).status).toBe(409);
      expect((await post("login", { password: "wrongpass" })).status).toBe(401);
      expect((await post("password", { currentPassword: "abcdefgh", password: "ijklmnop", exposureConfirmed: false }, { cookie }, "PUT")).status).toBe(403);
      expect((await post("password", { currentPassword: "abcdefgh", password: "ijklmnop", exposureConfirmed: false }, { cookie, "x-raceiq-csrf": state.csrf }, "PUT")).status).toBe(200);
      const login = await post("login", { password: "ijklmnop" });
      expect(login.status).toBe(200);
      const nextCookie = login.headers.get("set-cookie")!.split(";")[0];
      const nextStatus = await app.fetch(new Request("http://localhost:3117/api/auth/status", { headers: { cookie: nextCookie } }));
      const nextState = (await nextStatus.json()) as { csrf: string };
      expect((await post("logout", {}, { cookie: nextCookie, "x-raceiq-csrf": nextState.csrf })).status).toBe(200);
      expect(await f.auth.session(request("/ws", { cookie: nextCookie }))).toBeNull();
    } finally {
      await f.close();
    }
  });
  test("auth status applies development onboarding overrides without changing saved progress", async () => {
    const f = await fixture();
    const args = process.argv;
    try {
      await f.auth.initialize(false);
      await f.auth.setup(null, true);
      setDashboardAuth(f.auth);
      for (const onboarding of [false, true]) {
        saveSettings({ ...loadSettings({ syncLaunchOnLogin: false }), onboardingComplete: onboarding });
        process.argv = [...args.slice(0, 2), "--onboarding", String(onboarding)];
        const response = await authRoutes.fetch(request("/api/auth/status"));
        expect(response.status).toBe(200);
        expect((await response.json()).onboardingComplete).toBe(!onboarding);
        expect(loadSettings({ syncLaunchOnLogin: false }).onboardingComplete).toBe(onboarding);
      }
    } finally {
      process.argv = args;
      await f.close();
    }
  });
  test("fresh setup blocks application data, defaults to loopback and saves explicit disabled protection", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(false);
      const policy = await createHttpAccess({ NODE_ENV: "production" }, f.auth);
      expect(policy.hostname).toBe("127.0.0.1");
      for (const path of ["/api/laps", "/api/settings", "/studio-api"]) expect((await policy.authorize(request(path)))?.status).toBe(423);
      expect(await policy.authorize(request("/api/auth/status"))).toBeUndefined();
      await expect(f.auth.setup(null, false)).rejects.toThrow("confirm_exposure");
      await f.auth.setup(null, true);
      expect(await f.auth.isPending()).toBe(false);
      expect(await f.auth.isProtected()).toBe(false);
      expect(await policy.authorize(request())).toBeUndefined();
      expect(await (await DashboardAuth.create(f.db, f.path, {})).isPending()).toBe(false);
      await expect(f.auth.setup("abcdefgh", false)).rejects.toThrow("already_configured");
    } finally {
      await f.close();
    }
  });

  test("only one concurrent visitor can complete setup", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(false);
      const outcomes = await Promise.allSettled([f.auth.setup("abcdefgh", false), f.auth.setup("ijklmnop", false)]);
      expect(outcomes.filter((value) => value.status === "fulfilled")).toHaveLength(1);
      expect(outcomes.filter((value) => value.status === "rejected")).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test("letters-only passwords work; hashes and sessions are salted and durable; writes require CSRF", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(false);
      await expect(f.auth.setup("abcdefg", false)).rejects.toThrow("password_length");
      await f.auth.setup("abcdefgh", false);
      const hashResult = await f.db.execute("SELECT password_hash FROM dashboard_access");
      const hash = hashResult.rows[0]!.password_hash as string;
      expect(hash).toStartWith("$argon2id$");
      expect(hash).not.toContain("abcdefgh");
      const policy = await createHttpAccess({ NODE_ENV: "production" }, f.auth);
      expect((await policy.authorize(request()))?.status).toBe(401);
      expect((await policy.authorize(request("/api/settings")))?.status).toBe(401);
      await expect(f.auth.login("wrongpass", request())).rejects.toThrow("incorrect_password");
      const session = await f.auth.login("abcdefgh", request());
      expect(session.cookie).toContain("HttpOnly; SameSite=Strict");
      const authenticated = cookieRequest(session.cookie);
      expect(await policy.authorize(authenticated)).toBeUndefined();
      expect((await policy.authorize(cookieRequest(session.cookie, {}, "PUT")))?.status).toBe(403);
      expect(await policy.authorize(cookieRequest(session.cookie, { "x-raceiq-csrf": session.csrf }, "PUT"))).toBeUndefined();
      expect((await policy.authorize(cookieRequest(session.cookie, { origin: "https://attacker.example", "x-raceiq-csrf": session.csrf }, "PUT")))?.status).toBe(403);
      const restartedDb = createClient({ url: `file:${f.path}` });
      try {
        const restarted = await DashboardAuth.create(restartedDb, f.path, {});
        expect((await restarted.session(authenticated))?.csrf).toBe(session.csrf);
        expect(JSON.stringify(await restarted.status(authenticated))).not.toContain(hash);
      } finally {
        await restartedDb.close();
      }
      await f.auth.logout(authenticated);
      expect((await policy.authorize(authenticated))?.status).toBe(401);
    } finally {
      await f.close();
    }
  });

  test("password changes, disable and CLI recovery invalidate sessions across processes", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(false);
      await f.auth.setup("abcdefgh", false);
      const session = await f.auth.login("abcdefgh", request());
      await expect(f.auth.changePassword("incorrect", null, true)).rejects.toThrow("incorrect_password");
      await f.auth.changePassword("abcdefgh", "ijklmnop", false);
      expect(await f.auth.session(cookieRequest(session.cookie))).toBeNull();
      const second = await f.auth.login("ijklmnop", request());
      await recoverPassword(f.path, "qrstuvwx");
      expect(await f.auth.session(cookieRequest(second.cookie))).toBeNull();
      await expect(f.auth.login("ijklmnop", request())).rejects.toThrow("incorrect_password");
      const recovered = await f.auth.login("qrstuvwx", request());
      expect((await f.auth.session(cookieRequest(recovered.cookie)))?.csrf).toBe(recovered.csrf);
      await expect(f.auth.changePassword("qrstuvwx", null, false)).rejects.toThrow("confirm_exposure");
      await f.auth.changePassword("qrstuvwx", null, true);
      expect(await f.auth.isProtected()).toBe(false);
    } finally {
      await f.close();
    }
  });
  test("password changes persist explicit auth method across owner claim", async () => {
    for (const [password, expected] of [[null, "none"], ["ijklmnop", "password"]] as const) {
      const f = await fixture();
      try {
        await f.auth.initialize(false);
        await f.auth.setup("abcdefgh", false);
        await f.auth.changePassword("abcdefgh", password, true);
        await f.db.execute("UPDATE local_account_owner SET online_user_id = 'claimed-user' WHERE id = 1");
        const restartedDb = createClient({ url: `file:${f.path}` });
        try {
          const restarted = await DashboardAuth.create(restartedDb, f.path, {});
          expect((await restarted.status(request())).method).toBe(expected);
        } finally {
          await restartedDb.close();
        }
      } finally {
        await f.close();
      }
    }
  });
  test("disabled auth can switch to password without Discord owner inference", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(false);
      await f.auth.setup(null, true);
      await f.auth.changePassword("", "abcdefgh", false);
      await f.db.execute("UPDATE local_account_owner SET online_user_id = 'claimed-user' WHERE id = 1");
      expect((await f.auth.status(request())).method).toBe("password");
    } finally {
      await f.close();
    }
  });
  test("setup rolls back access policy when auth method persistence fails", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(false);
      await f.db.execute("CREATE TRIGGER fail_dashboard_auth_method BEFORE INSERT ON dashboard_auth_method BEGIN SELECT RAISE(ABORT, 'method write failed'); END");
      await expect(f.auth.setup(null, true)).rejects.toThrow("method write failed");
      expect((await f.db.execute("SELECT mode FROM dashboard_access WHERE id = 1")).rows[0]?.mode).toBe("pending");
      expect((await f.db.execute("SELECT method FROM dashboard_auth_method WHERE id = 1")).rows).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test("CLI disable requires exposure confirmation, refuses overrides and preserves network configuration", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(true);
      await f.auth.setup("abcdefgh", false);
      const network = await f.auth.getNetwork();
      const session = await f.auth.login("abcdefgh", request());
      const run = async (args: string[], override = "") => {
        const child = Bun.spawn([process.execPath, join(import.meta.dir, "../../../src/index.ts"), "auth", "disable", ...args], {
          env: { ...process.env, DATA_DIR: dirname(f.path), RACEIQ_TEST_MODE: "0", NODE_ENV: "development",
            SERVER_PASSWORD: override, SERVER_HOST: "not-an-ip.invalid", SERVER_ALLOWED_ORIGINS: "not-an-origin" },
          stdout: "pipe",
          stderr: "pipe",
        });
        try {
          const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
          expect(existsSync(join(dirname(f.path), "chat-memory.db"))).toBe(false);
          expect(existsSync(join(dirname(f.path), "mastra-observability.duckdb"))).toBe(false);
          return { code, output: `${stdout}\n${stderr}` };
        } finally {
          child.kill();
          await child.exited;
        }
      };
      const unconfirmed = await run([]);
      expect(unconfirmed.code).not.toBe(0);
      expect(unconfirmed.output).toContain("--confirm-exposure");
      expect(await f.auth.isProtected()).toBe(true);
      const overridden = await run(["--confirm-exposure"], "abcdefgh");
      expect(overridden.code).not.toBe(0);
      expect(overridden.output).toContain("Remove SERVER_PASSWORD");
      expect(await f.auth.session(cookieRequest(session.cookie))).not.toBeNull();
      const disabled = await run(["--confirm-exposure"]);
      expect(disabled.code).toBe(0);
      expect(disabled.output).toContain("Dashboard password protection disabled");
      expect(await f.auth.isProtected()).toBe(false);
      expect(await f.auth.isPending()).toBe(false);
      expect(await f.auth.session(cookieRequest(session.cookie))).toBeNull();
      expect(await f.auth.getNetwork()).toEqual(network);
      const row = await f.db.execute("SELECT password_hash FROM dashboard_access WHERE id = 1");
      expect(row.rows[0]!.password_hash).toBeNull();
      const policy = await createHttpAccess({ NODE_ENV: "production" }, f.auth);
      expect(await policy.authorize(request("/api/laps"))).toBeUndefined();
      expect(await (await DashboardAuth.create(f.db, f.path, {})).isProtected()).toBe(false);
    } finally {
      await f.close();
    }
  });

  test("upgrade retains listener and environment protection without offering first-run setup", async () => {
    const f = await fixture({ SERVER_PASSWORD: "abcdefgh", SERVER_HOST: "0.0.0.0" });
    try {
      await f.auth.initialize(true);
      expect((await f.auth.getNetwork()).hosts).toEqual(["0.0.0.0"]);
      expect(await f.auth.isPending()).toBe(false);
      expect(await f.auth.isProtected()).toBe(true);
      expect(f.auth.overrides).toContain("SERVER_PASSWORD");
      await expect(f.auth.setup(null, true)).rejects.toThrow("already_configured");
      await expect(f.auth.changePassword("abcdefgh", null, true)).rejects.toThrow("environment_override");
      const withoutOverride = await DashboardAuth.create(f.db, f.path, {});
      expect(await withoutOverride.isProtected()).toBe(true);
      await withoutOverride.login("abcdefgh", request());
    } finally {
      await f.close();
    }
  });

  test("lost/corrupt configured state fails closed and recovery repairs a corrupt password", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(false);
      await f.auth.setup("abcdefgh", false);
      await f.db.execute("UPDATE dashboard_access SET password_hash = NULL");
      await expect(DashboardAuth.create(f.db, f.path, {})).rejects.toThrow("missing or corrupt");
      const recoveryDb = createClient({ url: `file:${f.path}` });
      try {
        await (await DashboardAuth.create(recoveryDb, f.path, {}, true)).reset("abcdefgh");
      } finally {
        await recoveryDb.close();
      }
      expect(await f.auth.isProtected()).toBe(true);
      await f.db.execute("DELETE FROM dashboard_access");
      await expect(f.auth.status(request())).rejects.toThrow("missing or corrupt");
      const missingDb = createClient({ url: `file:${f.path}` });
      try {
        const missing = await DashboardAuth.create(missingDb, f.path, {}, true);
        await expect(missing.reset("abcdefgh")).rejects.toThrow("restore_configuration");
      } finally {
        await missingDb.close();
      }
    } finally {
      await f.close();
    }
  });

  test("network origins remain inactive until explicitly enabled and persist across toggles", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(false);
      await f.auth.setup(null, true);
      await f.auth.saveNetwork({ hosts: ["127.0.0.1"], origins: ["https://raceiq.example.com"] });
      expect(await f.auth.getNetwork()).toEqual({ hosts: ["127.0.0.1"], origins: ["https://raceiq.example.com"], originsEnabled: false });
      let access = await createHttpAccess({ NODE_ENV: "production" }, f.auth);
      expect(await access.authorize(new Request("http://localhost:3117/", { headers: { origin: "https://raceiq.example.com" } }))).toMatchObject({ status: 403 });
      expect(await access.authorize(new Request("https://raceiq.example.com/", { headers: { origin: "https://raceiq.example.com" } }))).toBeUndefined();
      expect(await access.authorize(request("/", { origin: "https://attacker.example" }))).toMatchObject({ status: 403 });
      await f.auth.saveNetwork({ hosts: ["127.0.0.1"], origins: ["https://raceiq.example.com"], originsEnabled: true });
      access = await createHttpAccess({ NODE_ENV: "production" }, f.auth);
      expect(await access.authorize(request("/", { origin: "https://raceiq.example.com" }))).toBeUndefined();
      expect(await access.authorize(request("/", { origin: "https://attacker.example" }))).toMatchObject({ status: 403 });
      await f.auth.saveNetwork({ hosts: ["127.0.0.1"], origins: ["https://raceiq.example.com"], originsEnabled: false });
      expect((await f.auth.getNetwork()).origins).toEqual(["https://raceiq.example.com"]);
      expect((await f.auth.getNetwork()).originsEnabled).toBe(false);
    } finally {
      await f.close();
    }
  });

  test("legacy stored network defaults originsEnabled to false; environment allowlist cannot be disabled", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(false);
      await f.db.execute({ sql: "UPDATE dashboard_access SET network_json = ? WHERE id = 1", args: ['{"hosts":["127.0.0.1"],"origins":["https://raceiq.example.com"]}'] });
      expect((await f.auth.getNetwork()).originsEnabled).toBe(false);
      const environment = { NODE_ENV: "production", SERVER_ALLOWED_ORIGINS: "https://trusted.example" };
      const disabledOverride = await DashboardAuth.create(f.db, f.path, environment);
      const disabledOverrideAccess = await createHttpAccess(environment, disabledOverride);
      expect(await disabledOverrideAccess.authorize(new Request("https://trusted.example/", { headers: { origin: "https://trusted.example" } }))).toBeUndefined();
      expect(await disabledOverrideAccess.authorize(new Request("https://raceiq.example.com/", { headers: { origin: "https://raceiq.example.com" } }))).toMatchObject({ status: 403 });
      await f.db.execute({ sql: "UPDATE dashboard_access SET network_json = ? WHERE id = 1", args: ['{"hosts":["127.0.0.1"],"origins":["https://trusted.example"],"originsEnabled":true}'] });
      const overridden = await DashboardAuth.create(f.db, f.path, { SERVER_ALLOWED_ORIGINS: "https://trusted.example" });
      await expect(overridden.saveNetwork({ hosts: ["127.0.0.1"], origins: ["https://trusted.example"], originsEnabled: false })).rejects.toMatchObject({ code: "environment_override" });
      const access = await createHttpAccess({ NODE_ENV: "production", SERVER_ALLOWED_ORIGINS: "https://trusted.example" }, overridden);
      expect(await access.authorize(new Request("https://trusted.example/", { headers: { origin: "https://trusted.example" } }))).toBeUndefined();
      expect(await access.authorize(request("/", { origin: "https://raceiq.example.com" }))).toMatchObject({ status: 403 });
    } finally {
      await f.close();
    }
  });

  test("network choices do not change auth or include unselected interfaces", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(false);
      await f.auth.setup(null, true);
      expect(() => validateNetwork({ hosts: ["0.0.0.0"], origins: [] })).toThrow();
      expect(() => validateNetwork({ hosts: ["127.0.0.1"], origins: ["https://example.com/path"] })).toThrow();
      await f.auth.saveNetwork({ hosts: ["127.0.0.1"], origins: ["https://raceiq.example.com", "http://raceiq.tailnet.ts.net:3117"], originsEnabled: true });
      expect(await f.auth.isProtected()).toBe(false);
      expect((await f.auth.getNetwork()).hosts).toEqual(["127.0.0.1"]);
      const access = await createHttpAccess({ NODE_ENV: "production" }, f.auth);
      expect(await access.authorize(request("/ws", { origin: "https://raceiq.example.com" }))).toBeUndefined();
      expect((await access.authorize(request("/ws", { origin: "https://attacker.example" })))?.status).toBe(403);
      expect((await access.authorize(new Request("http://attacker.example:3117/api/laps")))?.status).toBe(403);
    } finally {
      await f.close();
    }
  });
  test("concurrent logins reserve verification capacity before reading credentials and release it afterward", async () => {
    const f = await fixture();
    try {
      await f.auth.initialize(false);
      await f.auth.setup("abcdefgh", false);
      const results = await Promise.allSettled([f.auth.login("abcdefgh", request()), f.auth.login("abcdefgh", request()), f.auth.login("abcdefgh", request())]);
      expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled", "rejected"]);
      expect(results[2]).toMatchObject({ reason: { code: "try_later", status: 429 } });
      for (const result of results) {
        if (result.status === "fulfilled") {
          expect((await f.auth.session(cookieRequest(result.value.cookie)))?.csrf).toBe(result.value.csrf);
        }
      }
      const next = await f.auth.login("abcdefgh", request());
      expect((await f.auth.session(cookieRequest(next.cookie)))?.csrf).toBe(next.csrf);
    } finally {
      await f.close();
    }
  });
});
