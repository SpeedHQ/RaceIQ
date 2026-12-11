/**
 * Game-overlay desktop E2E (scenarios S6-S9 of docs/plans/game-overlays-ui-plan.md).
 *
 * Drives the real Tauri host and real compiled backend and inspects the overlay
 * windows through the Win32 API (bun:ffi), not through the page.
 *
 * Prerequisites (this script never builds anything):
 *   1. bun run build                                                          -> dist/raceiq.exe
 *   2. cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml          -> target/debug/raceiq-desktop.exe
 *   3. Windows interactive desktop session; no RaceIQ desktop app already running
 *      (single-instance lock); "Keep running when closed" off in the desktop settings.
 *
 * Run: bun run e2e:overlays   (from apps/desktop)
 *
 * Each run uses an isolated temp data directory (RACEIQ_DESKTOP_DATA_DIR), a free
 * non-default SERVER_PORT and RACEIQ_FEATURE_GAME_OVERLAYS=true.
 *
 * Not externally triggerable (reported NOT-RUN): forcing an overlay window-creation
 * failure and a host that never answers `apply`. Both are covered by the backend
 * host-channel unit tests (`failed`/`window-error` and the apply timeout).
 *
 * Exit code: 0 when nothing FAILed, 1 on any FAIL, 2 when prerequisites are missing.
 */
import { dlopen } from "bun:ffi";
import { JSCallback } from "bun:ffi";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

type Status = "PASS" | "FAIL" | "NOT-RUN";
interface Result {
  id: string;
  title: string;
  status: Status;
  note: string;
}
const results: Result[] = [];
function record(id: string, title: string, status: Status, note = ""): void {
  results.push({ id, title, status, note });
}

const repoRoot = resolve(import.meta.dir, "../../..");
const distExe = join(repoRoot, "dist", "raceiq.exe");
const targetDir = process.env.CARGO_TARGET_DIR ?? join(repoRoot, "apps/desktop/src-tauri/target");
const hostExe = process.env.RACEIQ_DESKTOP_EXE ?? join(targetDir, "debug", "raceiq-desktop.exe");

function printTable(): void {
  console.log("\nScenario results");
  console.log("-".repeat(100));
  for (const r of results) {
    console.log(`${r.status.padEnd(8)} ${r.id.padEnd(5)} ${r.title}${r.note ? `  -- ${r.note}` : ""}`);
  }
  console.log("-".repeat(100));
}

function finish(code?: number): never {
  printTable();
  const failed = results.some((r) => r.status === "FAIL");
  process.exit(code ?? (failed ? 1 : 0));
}

if (process.platform !== "win32") {
  for (const [id, title] of [
    ["S6", "Start creates topmost, layered, click-through windows"],
    ["S7", "Edit mode, move, disable, restart persistence"],
    ["S8", "Window failure and graceful quit"],
    ["S9", "Backend without desktop host"],
  ])
    record(id, title, "NOT-RUN", "Windows only");
  finish(0);
}

const missing: string[] = [];
if (!existsSync(distExe)) missing.push(`${distExe} missing: run \`bun run build\` first.`);
if (!existsSync(hostExe))
  missing.push(`${hostExe} missing: run \`cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml\` first.`);
if (missing.length > 0) {
  console.error(missing.join("\n"));
  process.exit(2);
}

// ---------------------------------------------------------------- Win32 ---
const user32 = dlopen("user32.dll", {
  EnumWindows: { args: ["ptr", "i64"], returns: "bool" },
  GetWindowThreadProcessId: { args: ["u64", "ptr"], returns: "u32" },
  GetWindowLongPtrW: { args: ["u64", "i32"], returns: "i64" },
  GetWindowRect: { args: ["u64", "ptr"], returns: "bool" },
  GetClientRect: { args: ["u64", "ptr"], returns: "bool" },
  ClientToScreen: { args: ["u64", "ptr"], returns: "bool" },
  GetWindowTextW: { args: ["u64", "ptr", "i32"], returns: "i32" },
  IsWindowVisible: { args: ["u64"], returns: "bool" },
  SetWindowPos: { args: ["u64", "u64", "i32", "i32", "i32", "i32", "u32"], returns: "bool" },
  PostMessageW: { args: ["u64", "u32", "u64", "i64"], returns: "bool" },
  SetProcessDpiAwarenessContext: { args: ["i64"], returns: "bool" },
}).symbols;
const kernel32 = dlopen("kernel32.dll", {
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
  WaitForSingleObject: { args: ["u64", "u32"], returns: "u32" },
  GetExitCodeProcess: { args: ["u64", "ptr"], returns: "bool" },
  CloseHandle: { args: ["u64"], returns: "bool" },
}).symbols;

// Physical pixels everywhere: per-monitor-v2 awareness (-4).
user32.SetProcessDpiAwarenessContext(-4n);

const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;
const framed = (w: { client: { width: number; height: number }; outer: { width: number; height: number } }): boolean =>
  w.outer.width > w.client.width || w.outer.height > w.client.height;
const WS_EX_TRANSPARENT = 0x20;
const WS_EX_TOPMOST = 0x8;
const WS_EX_APPWINDOW = 0x40000;
const WS_EX_LAYERED = 0x80000;
const WM_CLOSE = 0x10;
const SWP_NOSIZE = 0x1;
const SWP_NOZORDER = 0x4;
const SWP_NOACTIVATE = 0x10;
const SYNCHRONIZE = 0x100000;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface WinInfo {
  hwnd: bigint;
  title: string;
  visible: boolean;
  style: number;
  exStyle: number;
  client: Rect;
  outer: Rect;
}

function windowsOfProcess(pid: number): WinInfo[] {
  const handles: bigint[] = [];
  const pidBuf = new Uint32Array(1);
  const callback = new JSCallback(
    (hwnd: bigint) => {
      user32.GetWindowThreadProcessId(hwnd, pidBuf);
      if (pidBuf[0] === pid) handles.push(BigInt(hwnd));
      return true;
    },
    { args: ["u64", "i64"], returns: "bool" },
  );
  try {
    user32.EnumWindows(callback.ptr, 0n);
  } finally {
    callback.close();
  }
  return handles.map((hwnd) => {
    const rect = new Int32Array(4);
    const point = new Int32Array(2);
    const text = new Uint16Array(256);
    user32.GetWindowRect(hwnd, rect);
    const outer = { x: rect[0]!, y: rect[1]!, width: rect[2]! - rect[0]!, height: rect[3]! - rect[1]! };
    user32.GetClientRect(hwnd, rect);
    const clientSize = { width: rect[2]!, height: rect[3]! };
    user32.ClientToScreen(hwnd, point);
    const length = user32.GetWindowTextW(hwnd, text, 256);
    return {
      hwnd,
      title: String.fromCharCode(...text.subarray(0, length)),
      visible: user32.IsWindowVisible(hwnd),
      style: Number(BigInt.asUintN(32, user32.GetWindowLongPtrW(hwnd, GWL_STYLE))),
      exStyle: Number(BigInt.asUintN(32, user32.GetWindowLongPtrW(hwnd, GWL_EXSTYLE))),
      client: { x: point[0]!, y: point[1]!, ...clientSize },
      outer,
    };
  });
}

const has = (value: number, mask: number): boolean => (value & mask) === mask;
const sameRect = (a: Rect, b: Rect): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const fmt = (r: Rect): string => `${r.x},${r.y} ${r.width}x${r.height}`;

// ------------------------------------------------------------- helpers ---
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(
  what: string,
  probe: () => T | Promise<T>,
  timeoutMs: number,
  intervalMs = 100,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const value = await probe();
      if (value) return value as NonNullable<T>;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) throw new Error(`timeout (${timeoutMs}ms) waiting for ${what}${last ? `: ${String(last)}` : ""}`);
    await sleep(intervalMs);
  }
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function freePort(): Promise<number> {
  const server = Bun.serve({ port: 0, fetch: () => new Response("") });
  const port = server.port;
  await server.stop(true);
  check(typeof port === "number", "no free port");
  return port;
}

function isProcessRunning(imageName: string): boolean {
  const out = Bun.spawnSync(["tasklist", "/FI", `IMAGENAME eq ${imageName}`, "/FO", "CSV", "/NH"]).stdout.toString();
  return out.toLowerCase().includes(imageName.toLowerCase());
}

function childProcessId(parentPid: number, name: string): number | null {
  const script = `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${parentPid}" | Where-Object { $_.Name -eq '${name}' } | Select-Object -First 1 -ExpandProperty ProcessId)`;
  const out = Bun.spawnSync(["powershell", "-NoProfile", "-NonInteractive", "-Command", script]).stdout.toString().trim();
  const pid = Number(out);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function killTree(pid: number | undefined): void {
  if (pid) Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"]);
}

// ----------------------------------------------------------------- API ---
interface HostStatus {
  state: string;
  reason?: string;
  editing: boolean;
}
interface Placement {
  id: string;
  widget: string;
  enabled: boolean;
  monitor: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
}
interface Layout {
  version: 1;
  unit: "metric" | "imperial";
  placements: Placement[];
}

interface JsonBody {
  editing?: boolean;
  error?: string;
}

class Api {
  cookie = "";
  csrf = "";
  constructor(readonly origin: string) {}

  headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = { Origin: this.origin, ...extra };
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.csrf) headers["X-RaceIQ-CSRF"] = this.csrf;
    return headers;
  }

  async call<T = JsonBody>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T | null }> {
    const res = await fetch(`${this.origin}${path}`, {
      method,
      headers: this.headers(body === undefined ? {} : { "Content-Type": "application/json" }),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as T | null;
    return { status: res.status, json };
  }

  adopt(res: Response): void {
    const cookie = res.headers.get("set-cookie");
    if (cookie) this.cookie = cookie.split(";")[0]!;
    const csrf = res.headers.get("x-raceiq-csrf");
    if (csrf) this.csrf = csrf;
  }

  /** Sets the dashboard password (BE8). Returns false and leaves the API open when setup is refused. */
  async setPassword(password: string): Promise<boolean> {
    const res = await fetch(`${this.origin}/api/auth/setup`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ password, exposureConfirmed: false }),
    });
    if (!res.ok) return false;
    this.adopt(res);
    return true;
  }

  async login(password: string): Promise<void> {
    this.cookie = "";
    this.csrf = "";
    const res = await fetch(`${this.origin}/api/auth/login`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ password }),
    });
    check(res.ok, `login failed: ${res.status}`);
    this.adopt(res);
  }

  host = async (): Promise<HostStatus> => (await this.call<HostStatus>("GET", "/api/overlays/host")).json!;
  layout = async (): Promise<Layout> => (await this.call<Layout>("GET", "/api/overlays/layout")).json!;
  putLayout = (layout: Layout) => this.call("PUT", "/api/overlays/layout", layout);
}

/** Counts `overlay-layout-updated` broadcasts on /ws. */
class LayoutWatcher {
  count = 0;
  usable = false;
  private socket: WebSocket | null = null;

  async open(api: Api): Promise<void> {
    const url = `${api.origin.replace("http", "ws")}/ws`;
    const socket = new WebSocket(url, { headers: api.headers() } as never);
    socket.onmessage = (event) => {
      try {
        if (JSON.parse(String(event.data)).type === "overlay-layout-updated") this.count += 1;
      } catch {
        // binary or non-JSON frame
      }
    };
    this.socket = socket;
    this.usable = await new Promise<boolean>((done) => {
      socket.onopen = () => done(true);
      socket.onerror = () => done(false);
      setTimeout(() => done(false), 3000);
    });
  }

  close(): void {
    this.socket?.close();
  }
}

// ---------------------------------------------------------------- host ---
interface Session {
  dataDir: string;
  port: number;
  origin: string;
  proc: Bun.Subprocess;
  pid: number;
  backendPid: number | null;
  output: { text: string };
}

function baseEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  for (const key of ["RACEIQ_TEST_MODE", "RACEIQ_E2E", "RACEIQ_DEV_UDP_PORT", "RACEIQ_DESKTOP", "RACEIQ_DESKTOP_OVERLAYS"])
    delete env[key];
  env.RACEIQ_FEATURE_GAME_OVERLAYS = "true";
  return env;
}

function collect(stream: ReadableStream<Uint8Array> | null | undefined, sink: { text: string }): void {
  if (!stream) return;
  void new Response(stream)
    .text()
    .then((text) => {
      sink.text += text;
    })
    .catch(() => undefined);
}

const sessions: Session[] = [];
const standalone: { proc: Bun.Subprocess | null } = { proc: null };

async function launchHost(dataDir: string, port: number): Promise<Session> {
  const env = baseEnv();
  env.RACEIQ_DESKTOP_DATA_DIR = dataDir;
  env.SERVER_PORT = String(port);
  env.WEBVIEW2_USER_DATA_FOLDER = join(dataDir, "..", `${dataDir.split(/[\\/]/).pop()}-webview`);
  const proc = Bun.spawn([hostExe], { env, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const output = { text: "" };
  collect(proc.stdout as ReadableStream<Uint8Array>, output);
  collect(proc.stderr as ReadableStream<Uint8Array>, output);
  const session: Session = {
    dataDir,
    port,
    origin: `http://127.0.0.1:${port}`,
    proc,
    pid: proc.pid,
    backendPid: null,
    output,
  };
  sessions.push(session);
  // The backend origin is deterministic: the host reserves exactly SERVER_PORT.
  await waitFor(
    "backend /api/auth/status",
    async () => {
      check(proc.exitCode === null, `host exited early (${proc.exitCode}): ${output.text.slice(-800)}`);
      const res = await fetch(`${session.origin}/api/auth/status`).catch(() => null);
      return res?.ok === true;
    },
    90_000,
    300,
  );
  session.backendPid = childProcessId(proc.pid, "raceiq.exe");
  return session;
}

const overlaysOf = (session: Session, widgets: readonly string[]): WinInfo[] =>
  windowsOfProcess(session.pid).filter((w) => w.visible && widgets.includes(w.title));

function expectOverlayWindow(win: WinInfo, bounds: Rect, mode: "locked" | "editing"): void {
  check(has(win.exStyle, WS_EX_TOPMOST), `${win.title}: expected TOPMOST, exStyle=0x${win.exStyle.toString(16)}`);
  check(!has(win.exStyle, WS_EX_APPWINDOW), `${win.title}: WS_EX_APPWINDOW set (taskbar button), exStyle=0x${win.exStyle.toString(16)}`);
  if (mode === "locked") {
    check(has(win.exStyle, WS_EX_LAYERED), `${win.title}: expected LAYERED, exStyle=0x${win.exStyle.toString(16)}`);
    check(has(win.exStyle, WS_EX_TRANSPARENT), `${win.title}: expected click-through, exStyle=0x${win.exStyle.toString(16)}`);
    check(!framed(win), `${win.title}: unexpected frame while locked (outer ${fmt(win.outer)}, client ${fmt(win.client)})`);
  } else {
    check(!has(win.exStyle, WS_EX_TRANSPARENT), `${win.title}: still click-through while editing`);
    check(framed(win), `${win.title}: no frame while editing`);
  }
  check(sameRect(win.client, bounds), `${win.title}: client ${fmt(win.client)} != expected ${fmt(bounds)}`);
}

interface QuitOutcome {
  hostExitCode: number | null;
  overlaysClosedFirst: boolean;
  backendExitCode: number | null;
  detail: string;
}

/** WM_CLOSE to the main window; records whether overlays vanish before the backend process exits. */
async function quitHost(session: Session, widgets: readonly string[]): Promise<QuitOutcome> {
  const main = windowsOfProcess(session.pid).find((w) => w.title === "RaceIQ");
  check(main, "main RaceIQ window not found");
  const backendHandle = session.backendPid
    ? kernel32.OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, session.backendPid)
    : 0n;
  const backendGone = (): boolean => backendHandle !== 0n && kernel32.WaitForSingleObject(backendHandle, 0) === 0;
  const startOverlays = overlaysOf(session, widgets).length;
  user32.PostMessageW(main.hwnd, WM_CLOSE, 0n, 0n);
  let overlaysGoneAt: number | null = null;
  let backendGoneAt: number | null = null;
  const alive = (): boolean => session.proc.exitCode === null;
  const deadline = Date.now() + 60_000;
  const t0 = performance.now();
  while (alive() && Date.now() < deadline) {
    if (overlaysGoneAt === null && startOverlays > 0 && overlaysOf(session, widgets).length === 0)
      overlaysGoneAt = performance.now() - t0;
    if (backendGoneAt === null && backendGone()) backendGoneAt = performance.now() - t0;
    await sleep(5);
  }
  if (backendGoneAt === null && backendGone()) backendGoneAt = performance.now() - t0;
  let backendExitCode: number | null = null;
  if (backendHandle !== 0n) {
    const code = new Uint32Array(1);
    if (kernel32.GetExitCodeProcess(backendHandle, code) && backendGoneAt !== null) backendExitCode = code[0]!;
    kernel32.CloseHandle(backendHandle);
  }
  if (alive()) {
    return {
      hostExitCode: null,
      overlaysClosedFirst: false,
      backendExitCode,
      detail: "host did not exit after WM_CLOSE (is 'keep running when closed' enabled in desktop-settings.json?)",
    };
  }
  const hostExitCode = await session.proc.exited;
  const closedFirst =
    startOverlays > 0 && overlaysGoneAt !== null && (backendGoneAt === null || overlaysGoneAt <= backendGoneAt);
  return {
    hostExitCode,
    overlaysClosedFirst: closedFirst,
    backendExitCode,
    detail: `overlays gone at ${overlaysGoneAt?.toFixed(0) ?? "never"}ms, backend gone at ${backendGoneAt?.toFixed(0) ?? "n/a"}ms (of ${startOverlays} windows)`,
  };
}

// ------------------------------------------------------------ scenarios ---
const PASSWORD = "overlay-e2e-password";
const layoutBase = (placements: Placement[]): Layout => ({ version: 1, unit: "metric", placements });
const placement = (widget: string, x: number, y: number, width: number, height: number): Placement => ({
  id: crypto.randomUUID(),
  widget,
  enabled: true,
  monitor: null,
  x,
  y,
  width,
  height,
  opacity: 0.9,
});
const fuel = placement("fuel", 120, 120, 420, 200);
const delta = placement("delta", 620, 120, 640, 80);
const widgets = [fuel.widget, delta.widget];
const boundsOf = (p: Placement): Rect => ({ x: p.x, y: p.y, width: p.width, height: p.height });

const quits: QuitOutcome[] = [];
let tmpRoot = "";

async function runDesktopScenarios(): Promise<void> {
  const dataDir = join(tmpRoot, "data");
  const port = await freePort();
  let session: Session | null = null;
  let passwordSet = false;
  let s6ok = false;

  // ------------------------------------------------------------- S6 ---
  try {
    session = await launchHost(dataDir, port);
    const api = new Api(session.origin);
    passwordSet = await api.setPassword(PASSWORD);
    const watcher = new LayoutWatcher();
    await watcher.open(api);
    const put = await api.putLayout(layoutBase([fuel, delta]));
    check(put.status === 200, `PUT layout -> ${put.status} ${JSON.stringify(put.json)}`);
    const start = await api.call("POST", "/api/overlays/host/start");
    check(start.status === 200, `POST start -> ${start.status} ${JSON.stringify(start.json)}`);
    await waitFor("host state running", async () => (await api.host()).state === "running", 30_000, 200);
    const wins = await waitFor("2 overlay windows", () => {
      const found = overlaysOf(session!, widgets);
      return found.length === 2 ? found : null;
    }, 15_000);
    await waitFor("locked (no caption) windows", () => overlaysOf(session!, widgets).every((w) => !framed(w)), 5000).catch(() => undefined);
    wins.splice(0, wins.length, ...overlaysOf(session, widgets));
    for (const p of [fuel, delta]) {
      const win = wins.find((w) => w.title === p.widget);
      check(win, `no window titled ${p.widget}`);
      expectOverlayWindow(win, boundsOf(p), "locked");
    }
    const first = wins.map((w) => String(w.hwnd)).sort();
    await api.call("POST", "/api/overlays/host/start");
    await sleep(1500);
    const again = overlaysOf(session, widgets);
    check(again.length === 2, `second start changed window count to ${again.length}`);
    check(
      JSON.stringify(again.map((w) => String(w.hwnd)).sort()) === JSON.stringify(first),
      "second start recreated windows",
    );
    check((await api.host()).state === "running", "state not running after second start");
    s6ok = true;
    record(
      "S6",
      "Start: 2 topmost/layered/click-through windows at saved bounds; second start idempotent",
      "PASS",
      passwordSet ? "dashboard password set" : "auth setup refused; ran without dashboard password",
    );

    // ----------------------------------------------------------- S7 ---
    try {
      check(s6ok, "S6 did not pass");
      const edit = await api.call("POST", "/api/overlays/host/editing", { editing: true });
      check(edit.status === 200 && edit.json?.editing === true, `editing true -> ${edit.status}`);
      await waitFor("edit frames", () => {
        const found = overlaysOf(session!, widgets);
        return found.length === 2 && found.every((w) => framed(w) && !has(w.exStyle, WS_EX_TRANSPARENT));
      }, 5000);
      for (const p of [fuel, delta])
        expectOverlayWindow(overlaysOf(session, widgets).find((w) => w.title === p.widget)!, boundsOf(p), "editing");

      const dx = 60;
      const dy = 40;
      const fuelWin = overlaysOf(session, widgets).find((w) => w.title === "fuel")!;
      await sleep(500);
      watcher.count = 0;
      const ok = user32.SetWindowPos(
        fuelWin.hwnd,
        0n,
        fuelWin.outer.x + dx,
        fuelWin.outer.y + dy,
        0,
        0,
        SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
      );
      check(ok, "SetWindowPos failed");
      const moved: Rect = { ...boundsOf(fuel), x: fuel.x + dx, y: fuel.y + dy };
      await waitFor("layout shows moved bounds within 2s", async () => {
        const stored = (await api.layout()).placements.find((p) => p.id === fuel.id);
        return stored && sameRect(boundsOf(stored), moved);
      }, 2000, 50);
      await sleep(1500);
      if (watcher.usable) check(watcher.count === 1, `expected exactly 1 overlay-layout-updated, got ${watcher.count}`);
      expectOverlayWindow(overlaysOf(session, widgets).find((w) => w.title === "fuel")!, moved, "editing");

      const lock = await api.call("POST", "/api/overlays/host/editing", { editing: false });
      check(lock.status === 200 && lock.json?.editing === false, `editing false -> ${lock.status}`);
      await waitFor("locked windows", () => {
        const found = overlaysOf(session!, widgets);
        return found.length === 2 && found.every((w) => has(w.exStyle, WS_EX_TRANSPARENT) && !framed(w));
      }, 5000);
      expectOverlayWindow(overlaysOf(session, widgets).find((w) => w.title === "fuel")!, moved, "locked");
      expectOverlayWindow(overlaysOf(session, widgets).find((w) => w.title === "delta")!, boundsOf(delta), "locked");

      const current = await api.layout();
      const disabled = layoutBase(current.placements.map((p) => (p.id === delta.id ? { ...p, enabled: false } : p)));
      check((await api.putLayout(disabled)).status === 200, "PUT disabling placement failed");
      await waitFor("disabled window closed", () => {
        const found = overlaysOf(session!, widgets);
        return found.length === 1 && found[0]!.title === "fuel";
      }, 5000);

      watcher.close();
      const q1 = await quitHost(session, widgets);
      quits.push(q1);
      check(q1.hostExitCode !== null, q1.detail);
      session = await launchHost(dataDir, port);
      const api2 = new Api(session.origin);
      if (passwordSet) await api2.login(PASSWORD);
      await waitFor("remembered overlays auto-start", async () => (await api2.host()).state === "running", 30_000, 200);
      const back = await waitFor("1 overlay window after restart", () => {
        const found = overlaysOf(session!, widgets);
        return found.length === 1 ? found : null;
      }, 15_000);
      expectOverlayWindow(back[0]!, moved, "locked");
      const stored = await api2.layout();
      check(stored.placements.find((p) => p.id === delta.id)?.enabled === false, "disabled flag not persisted");
      record("S7", "Edit mode frame, move persisted once, disable closes window, restart keeps position and auto-starts", "PASS");
    } catch (error) {
      record("S7", "Edit mode / move / disable / restart", "FAIL", String(error));
    }
  } catch (error) {
    if (!results.some((r) => r.id === "S6")) record("S6", "Start creates overlay windows", "FAIL", String(error));
    if (!results.some((r) => r.id === "S7")) record("S7", "Edit mode / move / disable / restart", "NOT-RUN", "S6 failed");
  }

  // ------------------------------------------------------------- S8 ---
  try {
    const live = sessions.at(-1);
    let outcome = quits.at(-1);
    if (live && live.proc.exitCode === null && quits.length < 2) {
      const before = overlaysOf(live, widgets).length;
      if (before > 0) {
        outcome = await quitHost(live, widgets);
        quits.push(outcome);
      }
    }
    check(quits.length > 0, "no graceful quit with running overlays was observed (earlier scenarios failed)");
    for (const q of quits) {
      check(q.hostExitCode === 0, `host exit code ${q.hostExitCode}: ${q.detail}`);
      check(q.overlaysClosedFirst, `overlays did not close before backend exit: ${q.detail}`);
      check(q.backendExitCode === 0 || q.backendExitCode === null, `backend exit code ${q.backendExitCode}`);
    }
    record(
      "S8b",
      "WM_CLOSE quit: overlays close before backend drain; host and backend exit 0",
      "PASS",
      quits.map((q) => q.detail).join(" | "),
    );
  } catch (error) {
    record("S8b", "Graceful quit ordering", "FAIL", String(error));
  }
  record(
    "S8a",
    "Window failure shows failed/window-error, Start retries; silent host ends failed",
    "NOT-RUN",
    "not externally triggerable (valid layouts never fail window creation); covered by host-channel backend unit tests",
  );
  if (session && session.proc.exitCode === null) killTree(session.pid);
}

async function runStandaloneScenario(): Promise<void> {
  const dataDir = join(tmpRoot, "standalone");
  const port = await freePort();
  const env = baseEnv();
  env.DATA_DIR = dataDir;
  env.SERVER_PORT = String(port);
  env.RACEIQ_SHUTDOWN_STDIN = "1";
  const proc = Bun.spawn([distExe], { env, cwd: join(repoRoot, "dist"), stdout: "pipe", stderr: "pipe", stdin: "pipe" });
  standalone.proc = proc;
  const output = { text: "" };
  collect(proc.stdout as ReadableStream<Uint8Array>, output);
  collect(proc.stderr as ReadableStream<Uint8Array>, output);
  const origin = `http://127.0.0.1:${port}`;
  try {
    const api = new Api(origin);
    await waitFor("standalone backend", async () => {
      check(proc.exitCode === null, `backend exited early: ${output.text.slice(-600)}`);
      return (await fetch(`${origin}/api/auth/status`).catch(() => null))?.ok === true;
    }, 60_000, 300);
    check(await api.setPassword(PASSWORD), "auth setup refused on standalone backend");
    const status = await api.host();
    check(status.state === "unsupported", `state ${status.state}, expected unsupported`);
    check(status.reason === "no-desktop-host", `reason ${status.reason}, expected no-desktop-host`);
    const start = await api.call("POST", "/api/overlays/host/start");
    check(start.status === 409, `POST start -> ${start.status}, expected 409`);
    check(start.json?.error === "unsupported", `409 body ${JSON.stringify(start.json)}`);
    record("S9", "Standalone raceiq.exe: host unsupported/no-desktop-host, start returns 409", "PASS");
  } catch (error) {
    record("S9", "Standalone raceiq.exe without desktop host", "FAIL", String(error));
  } finally {
    try {
      (proc.stdin as { write(data: string): unknown; flush(): unknown }).write("shutdown\n");
      (proc.stdin as { flush(): unknown }).flush();
      await Promise.race([proc.exited, sleep(15_000)]);
    } catch {
      // pipe already closed
    }
    if (proc.exitCode === null) killTree(proc.pid);
  }
}

// ----------------------------------------------------------------- main ---
async function main(): Promise<void> {
  if (isProcessRunning("raceiq-desktop.exe")) {
    console.error("A RaceIQ desktop app is already running (single-instance lock). Quit it and re-run.");
    process.exit(2);
  }
  tmpRoot = mkdtempSync(join(tmpdir(), "raceiq-overlay-e2e-"));
  try {
    await runDesktopScenarios();
  } catch (error) {
    record("S6", "Desktop scenarios", "FAIL", String(error));
  }
  try {
    await runStandaloneScenario();
  } catch (error) {
    if (!results.some((r) => r.id === "S9")) record("S9", "Standalone raceiq.exe", "FAIL", String(error));
  }
}

try {
  await main();
} finally {
  for (const s of sessions) if (s.proc.exitCode === null) killTree(s.pid);
  for (const s of sessions) killTree(s.backendPid ?? undefined);
  if (standalone.proc && standalone.proc.exitCode === null) killTree(standalone.proc.pid);
  await sleep(500);
  if (tmpRoot) {
    for (const path of [tmpRoot, `${tmpRoot}-webview`])
      try {
        rmSync(path, { recursive: true, force: true });
      } catch {
        // locked files are left for the OS temp cleaner
      }
  }
}
results.sort((a, b) => a.id.localeCompare(b.id));
finish();
