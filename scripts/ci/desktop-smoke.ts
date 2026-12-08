import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";

const IS_WINDOWS = process.platform === "win32";
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const INNO_UNINSTALL_KEY = String.raw`Software\Microsoft\Windows\CurrentVersion\Uninstall\{d023ef37-98d7-40de-94b3-58cea61b4d95}_is1`;
const NSIS_UNINSTALL_ROOT = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall`;
const AI_KEY_TARGET = "RaceIQ:gemini-api-key";

export const installDir = IS_WINDOWS ? join(process.env.LOCALAPPDATA ?? "", "RaceIQ") : "";

function exec(command: string, args: string[], allowFailure = false): { status: number; out: string } {
  const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true });
  const out = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (!allowFailure && result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed (${result.status}): ${out}`);
  return { status: result.status ?? -1, out };
}

export function backendRunning(): boolean {
  if (IS_WINDOWS) return /raceiq\.exe/i.test(exec("tasklist", ["/FI", "IMAGENAME eq raceiq.exe", "/NH"], true).out);
  return exec("pgrep", ["-x", "raceiq"], true).status === 0;
}

export function killEverything(): void {
  if (IS_WINDOWS) {
    for (const image of ["RaceIQ.exe", "raceiq.exe"]) exec("taskkill", ["/F", "/T", "/IM", image], true);
  } else {
    exec("pkill", ["-9", "-x", "raceiq"], true);
    exec("pkill", ["-9", "-f", "RaceIQ.*AppImage"], true);
  }
}

export async function waitFor<T>(what: string, timeoutMs: number, probe: () => Promise<T | undefined | false> | T | undefined | false): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await sleep(1000);
  }
  throw new Error(`Timed out after ${timeoutMs / 1000}s waiting for ${what}`);
}

export function startXvfb(): ChildProcess | undefined {
  if (IS_WINDOWS) return undefined;
  const display = ":99";
  const xvfb = spawn("Xvfb", [display, "-screen", "0", "1280x800x24"], { stdio: "ignore" });
  process.env.DISPLAY = display;
  return xvfb;
}

export interface LaunchedApp {
  child: ChildProcess;
  url: string;
  dataDir: string;
  stderr: () => string;
}

export async function launchApp(executable: string, dataDir: string | undefined, extraEnv: Record<string, string> = {}): Promise<LaunchedApp> {
  const env: Record<string, string | undefined> = { ...process.env, APPIMAGE_EXTRACT_AND_RUN: "1", ...extraEnv };
  if (dataDir) env.RACEIQ_DESKTOP_DATA_DIR = dataDir;
  const child = spawn(executable, [], { env, detached: !IS_WINDOWS, stdio: ["ignore", "pipe", "pipe"], windowsHide: false });
  let captured = "";
  const collect = (chunk: Buffer) => { captured = (captured + chunk.toString()).slice(-20000); };
  child.stdout!.on("data", collect);
  child.stderr!.on("data", collect);
  const app: LaunchedApp = { child, url: "", dataDir: dataDir ?? "", stderr: () => captured };
  const readyUrl = (text: string) => /raceiq-ready[^\n]*?"url"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? /"url"\s*:\s*"([^"]+)"[^\n]*raceiq-ready/.exec(text)?.[1];
  try {
    app.url = await waitFor("raceiq-ready", 120000, () => {
      if (child.exitCode !== null) throw new Error(`RaceIQ exited early (${child.exitCode}):\n${captured}`);
      const logPath = dataDir ? join(dataDir, "raceiq.log") : "";
      return readyUrl(captured) ?? (logPath && existsSync(logPath) ? readyUrl(readFileSync(logPath, "utf8")) : undefined);
    });
  } catch (error) {
    const logPath = dataDir ? join(dataDir, "raceiq.log") : "";
    console.error(`--- host output ---\n${captured}\n--- raceiq.log ---\n${logPath && existsSync(logPath) ? readFileSync(logPath, "utf8").slice(-4000) : "(none)"}`);
    throw error;
  }
  return app;
}

export async function assertHealthy(url: string): Promise<void> {
  const response = await fetch(`${url}/api/health`);
  if (response.status !== 200) throw new Error(`GET ${url}/api/health returned ${response.status}`);
}

export async function quitGracefully(app: LaunchedApp): Promise<void> {
  const exited = new Promise<void>((done) => (app.child.exitCode !== null ? done() : app.child.once("exit", () => done())));
  if (IS_WINDOWS) exec("taskkill", ["/PID", String(app.child.pid)], true);
  else process.kill(-app.child.pid!, "SIGTERM");
  await Promise.race([exited, sleep(60000)]);
  await waitFor("backend process to exit", 45000, () => !backendRunning());
}

function installApp(installerOrImage: string): string {
  if (IS_WINDOWS) {
    exec(installerOrImage, ["/S"]);
    const exe = join(installDir, "RaceIQ.exe");
    if (!existsSync(exe)) throw new Error(`Installer did not create ${exe}`);
    return exe;
  }
  const target = join(mkdtempSync(join(tmpdir(), "raceiq-appimage-")), basename(installerOrImage));
  copyFileSync(installerOrImage, target);
  chmodSync(target, 0o755);
  return target;
}

async function freshSmoke(installerOrImage: string): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "raceiq-data-"));
  const xvfb = startXvfb();
  try {
    const executable = installApp(installerOrImage);
    // The NSIS installer may auto-launch the app; start from a clean process table.
    killEverything();
    await sleep(2000);
    const app = await launchApp(executable, dataDir);
    await assertHealthy(app.url);
    if (!existsSync(join(dataDir, "app.db"))) throw new Error(`Backend did not use RACEIQ_DESKTOP_DATA_DIR (${dataDir})`);
    await quitGracefully(app);
    console.log(`PASS fresh launch: ${app.url} healthy, backend stopped after quit`);
  } finally {
    killEverything();
    xvfb?.kill();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

function registryKeyExists(hive: "HKCU" | "HKLM", key: string): boolean {
  return exec("reg", ["query", `${hive}\\${key}`], true).status === 0;
}

async function innoMigrationSmoke(nsisInstaller: string): Promise<void> {
  if (!IS_WINDOWS) throw new Error("inno-migration runs on Windows only");
  const downloads = mkdtempSync(join(tmpdir(), "raceiq-inno-"));
  exec("gh", ["release", "download", "--pattern", "RaceIQ-Setup-v*.exe", "--dir", downloads]);
  const oldInstaller = join(downloads, exec("cmd", ["/c", "dir", "/b", downloads]).out.split(/\r?\n/).find((name) => /^RaceIQ-Setup-v.*\.exe$/.test(name)) ?? "");
  exec(oldInstaller, ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"]);
  const hive = registryKeyExists("HKCU", INNO_UNINSTALL_KEY) ? "HKCU" : registryKeyExists("HKLM", INNO_UNINSTALL_KEY) ? "HKLM" : undefined;
  if (!hive) {
    console.log("::warning::Latest published release is not an Inno installer; E4 migration not exercised");
    return;
  }
  killEverything();

  const dataDir = join(process.env.APPDATA ?? "", "RaceIQ");
  mkdirSync(dataDir, { recursive: true });
  const dbPath = join(dataDir, "app.db");
  const seeded = createClient({ url: pathToFileURL(dbPath).href });
  await seeded.batch(["CREATE TABLE IF NOT EXISTS smoke_marker (value TEXT)", "INSERT INTO smoke_marker (value) VALUES ('inno-era')"]);
  await seeded.execute("PRAGMA wal_checkpoint(TRUNCATE)");
  seeded.close();
  const seedHash = createHash("sha256").update(readFileSync(dbPath)).digest("hex");
  exec("cmdkey", [`/generic:${AI_KEY_TARGET}`, "/user:x", "/pass:y"]);

  try {
    exec(nsisInstaller, ["/S"]);
    killEverything();
    await sleep(2000);

    const afterHash = createHash("sha256").update(readFileSync(dbPath)).digest("hex");
    if (afterHash !== seedHash) throw new Error("app.db changed during installation");
    if (!exec("cmdkey", [`/list:${AI_KEY_TARGET}`], true).out.includes(AI_KEY_TARGET)) throw new Error("Stored AI key was removed by the migration");
    if (registryKeyExists(hive, INNO_UNINSTALL_KEY)) throw new Error("Inno uninstall registry key still present");
    if (existsSync(join(installDir, "unins000.exe"))) throw new Error("Inno uninstaller left behind");
    const entries = exec("reg", ["query", NSIS_UNINSTALL_ROOT, "/s", "/v", "DisplayName", "/f", "RaceIQ", "/d"], true).out.match(/DisplayName/g) ?? [];
    if (entries.length !== 1) throw new Error(`Expected exactly one RaceIQ uninstall entry, found ${entries.length}`);

    const app = await launchApp(join(installDir, "RaceIQ.exe"), undefined);
    await assertHealthy(app.url);
    await quitGracefully(app);
    const reader = createClient({ url: pathToFileURL(dbPath).href });
    const { rows } = await reader.execute("SELECT value FROM smoke_marker");
    reader.close();
    if (rows.length !== 1) throw new Error("Legacy app.db rows were lost after launching the new app");
    console.log("PASS inno -> nsis migration: data intact, AI key intact, Inno key removed, app launches");
  } finally {
    killEverything();
    exec("cmdkey", [`/delete:${AI_KEY_TARGET}`], true);
  }
}

async function zsyncSmoke(newImage: string, zsyncFile: string, oldImage: string): Promise<void> {
  const directory = dirname(resolve(zsyncFile));
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const file = Bun.file(join(directory, decodeURIComponent(new URL(request.url).pathname.slice(1))));
      return file.size ? new Response(file) : new Response("not found", { status: 404 });
    },
  });
  const output = join(mkdtempSync(join(tmpdir(), "raceiq-zsync-")), "updated.AppImage");
  try {
    exec("zsync", ["-i", resolve(oldImage), "-o", output, `http://127.0.0.1:${server.port}/${basename(zsyncFile)}`]);
    const expected = createHash("sha256").update(readFileSync(newImage)).digest("hex");
    const actual = createHash("sha256").update(readFileSync(output)).digest("hex");
    if (expected !== actual) throw new Error("zsync result differs from the new AppImage");
    console.log("PASS zsync reproduces the new AppImage byte-for-byte");
  } finally {
    server.stop(true);
    rmSync(dirname(output), { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [mode, ...args] = process.argv.slice(2);
  const usage = "Usage: desktop-smoke.ts fresh <installer|AppImage> | inno-migration <nsis-installer> | zsync <new.AppImage> <new.AppImage.zsync> <old.AppImage>";
  try {
    if (mode === "fresh" && args[0]) await freshSmoke(resolve(args[0]));
    else if (mode === "inno-migration" && args[0]) await innoMigrationSmoke(resolve(args[0]));
    else if (mode === "zsync" && args.length === 3) await zsyncSmoke(resolve(args[0]!), resolve(args[1]!), resolve(args[2]!));
    else throw new Error(usage);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
