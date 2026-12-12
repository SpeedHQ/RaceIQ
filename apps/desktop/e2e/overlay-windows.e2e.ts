/**
 * Game-overlay desktop E2E (scenarios S6-S10 of docs/plans/game-overlays-ui-plan.md).
 *
 * Drives the real Tauri host and real compiled backend and inspects the single
 * transparent overlay canvas window ("RaceIQ overlays") through the Win32 API (bun:ffi), not through the page.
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
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    ["S6", "Start creates one borderless topmost click-through canvas over all monitors"],
    ["S7", "Edit mode, WM_CLOSE ends editing, API layout edits, restart persistence"],
    ["S8", "Window failure and graceful quit"],
    ["S9", "Backend without desktop host"],
    ["S10", "Overlays follow the game's foreground state"],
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
  GetSystemMetrics: { args: ["i32"], returns: "i32" },
  PostMessageW: { args: ["u64", "u32", "u64", "i64"], returns: "bool" },
  SetProcessDpiAwarenessContext: { args: ["i64"], returns: "bool" },
  SetForegroundWindow: { args: ["u64"], returns: "bool" },
  GetForegroundWindow: { args: [], returns: "u64" },
  keybd_event: { args: ["u8", "u8", "u32", "u64"], returns: "void" },
  GetDC: { args: ["u64"], returns: "u64" },
  ReleaseDC: { args: ["u64", "u64"], returns: "i32" },
}).symbols;
const kernel32 = dlopen("kernel32.dll", {
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
  WaitForSingleObject: { args: ["u64", "u32"], returns: "u32" },
  GetExitCodeProcess: { args: ["u64", "ptr"], returns: "bool" },
  CloseHandle: { args: ["u64"], returns: "bool" },
}).symbols;
const gdi32 = dlopen("gdi32.dll", {
  GetPixel: { args: ["u64", "i32", "i32"], returns: "u32" },
}).symbols;

/** Composed screen colour at a virtual-screen point (COLORREF). */
function screenPixel(x: number, y: number): number {
  const dc = user32.GetDC(0n);
  try {
    return gdi32.GetPixel(dc, x, y);
  } finally {
    user32.ReleaseDC(0n, dc);
  }
}
/** Inside the fake game window and outside every test placement on the primary monitor. */
const CLEAR_POINT = { x: 480, y: 560 } as const;

// Physical pixels everywhere: per-monitor-v2 awareness (-4).
user32.SetProcessDpiAwarenessContext(-4n);

const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;
const CANVAS_TITLE = "RaceIQ overlays";
const EDITOR_TITLE = "RaceIQ overlay editor";
const WS_EX_TRANSPARENT = 0x20;
const WS_EX_TOPMOST = 0x8;
const WS_EX_APPWINDOW = 0x40000;
const WS_EX_LAYERED = 0x80000;
const WM_CLOSE = 0x10;
const WS_EX_TOOLWINDOW = 0x80;
const SM_XVIRTUALSCREEN = 76;
const SM_YVIRTUALSCREEN = 77;
const SM_CXVIRTUALSCREEN = 78;
const SM_CYVIRTUALSCREEN = 79;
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
const fakeApps: Bun.Subprocess[] = [];

// ---------------------------------------------------------- fake game ---
const FAKE_APP_TITLE = "RaceIQ overlay e2e app";
/** Runs under a renamed copy of Bun: one plain top-level window, with its messages pumped. */
const FAKE_APP_SCRIPT = `
import { dlopen } from "bun:ffi";
const user32 = dlopen("user32.dll", {
  CreateWindowExW: { args: ["u32", "ptr", "ptr", "u32", "i32", "i32", "i32", "i32", "u64", "u64", "u64", "u64"], returns: "u64" },
  PeekMessageW: { args: ["ptr", "u64", "u32", "u32", "u32"], returns: "bool" },
  TranslateMessage: { args: ["ptr"], returns: "bool" },
  DispatchMessageW: { args: ["ptr"], returns: "i64" },
}).symbols;
const wide = (text) => Buffer.from(text + "\\0", "utf16le");
const WS_OVERLAPPEDWINDOW_VISIBLE = 0x10cf0000;
user32.CreateWindowExW(0, wide("STATIC"), wide(${JSON.stringify(FAKE_APP_TITLE)}), WS_OVERLAPPEDWINDOW_VISIBLE, 200, 200, 640, 480, 0n, 0n, 0n, 0n);
const msg = new Uint8Array(64);
setInterval(() => { while (user32.PeekMessageW(msg, 0n, 0, 0, 1)) { user32.TranslateMessage(msg); user32.DispatchMessageW(msg); } }, 20);
`;

interface FakeApp {
  hwnd: bigint;
}

/** Overlays show only while a registered game executable is in front, so the E2E needs one. */
async function launchFakeApp(exeName: string): Promise<FakeApp> {
  const exe = join(tmpRoot, exeName);
  const script = join(tmpRoot, "fake-app.js");
  copyFileSync(process.execPath, exe);
  writeFileSync(script, FAKE_APP_SCRIPT);
  const proc = Bun.spawn([exe, script], { stdout: "ignore", stderr: "inherit" });
  fakeApps.push(proc);
  const hwnd = await waitFor(`${exeName} window`, () => windowsOfProcess(proc.pid).find((w) => w.visible && w.title === FAKE_APP_TITLE)?.hwnd, 15_000);
  return { hwnd };
}

async function bringToFront(app: FakeApp): Promise<void> {
  // A tapped Alt key lets this process move the foreground (Windows foreground lock).
  const VK_MENU = 0x12;
  const KEYEVENTF_KEYUP = 0x2;
  await waitFor("foreground window", () => {
    user32.keybd_event(VK_MENU, 0, 0, 0n);
    user32.keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, 0n);
    user32.SetForegroundWindow(app.hwnd);
    return user32.GetForegroundWindow() === app.hwnd;
  }, 5000, 200);
}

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

const canvasWindowsOf = (session: Session): WinInfo[] =>
  windowsOfProcess(session.pid).filter((w) => w.title === CANVAS_TITLE);
const overlaysOf = (session: Session): WinInfo[] => canvasWindowsOf(session).filter((w) => w.visible);
/** Visible windows that belong to the retired per-widget / editor designs. */
const extraOverlayWindows = (session: Session): WinInfo[] =>
  windowsOfProcess(session.pid).filter((w) => w.visible && (w.title === EDITOR_TITLE || w.title === "fuel" || w.title === "delta"));

/** The union of all monitor rectangles, in physical pixels. */
function virtualScreen(): Rect {
  return {
    x: user32.GetSystemMetrics(SM_XVIRTUALSCREEN),
    y: user32.GetSystemMetrics(SM_YVIRTUALSCREEN),
    width: user32.GetSystemMetrics(SM_CXVIRTUALSCREEN),
    height: user32.GetSystemMetrics(SM_CYVIRTUALSCREEN),
  };
}

function expectCanvasWindow(win: WinInfo, mode: "locked" | "editing"): void {
  const ex = `exStyle=0x${win.exStyle.toString(16)}`;
  check(has(win.exStyle, WS_EX_TOPMOST), `canvas: expected TOPMOST, ${ex}`);
  check(has(win.exStyle, WS_EX_TOOLWINDOW), `canvas: expected TOOLWINDOW, ${ex}`);
  check(!has(win.exStyle, WS_EX_APPWINDOW), `canvas: WS_EX_APPWINDOW set (taskbar button), ${ex}`);
  check(
    win.client.width === win.outer.width && win.client.height === win.outer.height,
    `canvas: not borderless (outer ${fmt(win.outer)}, client ${fmt(win.client)})`,
  );
  const screen = virtualScreen();
  check(sameRect(win.outer, screen), `canvas: rect ${fmt(win.outer)} != all-monitor union ${fmt(screen)}`);
  if (mode === "locked") {
    check(has(win.exStyle, WS_EX_LAYERED), `canvas: expected LAYERED while locked, ${ex}`);
    check(has(win.exStyle, WS_EX_TRANSPARENT), `canvas: expected click-through while locked, ${ex}`);
  } else {
    check(!has(win.exStyle, WS_EX_TRANSPARENT), `canvas: still click-through while editing, ${ex}`);
  }
}

interface QuitOutcome {
  hostExitCode: number | null;
  overlaysClosedFirst: boolean;
  backendExitCode: number | null;
  detail: string;
}

/** WM_CLOSE to the main window; records whether overlays vanish before the backend process exits. */
async function quitHost(session: Session): Promise<QuitOutcome> {
  const main = windowsOfProcess(session.pid).find((w) => w.title === "RaceIQ");
  check(main, "main RaceIQ window not found");
  const backendHandle = session.backendPid
    ? kernel32.OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, session.backendPid)
    : 0n;
  const backendGone = (): boolean => backendHandle !== 0n && kernel32.WaitForSingleObject(backendHandle, 0) === 0;
  const startOverlays = overlaysOf(session).length;
  user32.PostMessageW(main.hwnd, WM_CLOSE, 0n, 0n);
  let overlaysGoneAt: number | null = null;
  let backendGoneAt: number | null = null;
  const alive = (): boolean => session.proc.exitCode === null;
  const deadline = Date.now() + 60_000;
  const t0 = performance.now();
  while (alive() && Date.now() < deadline) {
    if (overlaysGoneAt === null && startOverlays > 0 && overlaysOf(session).length === 0)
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
const boundsOf = (p: Placement): Rect => ({ x: p.x, y: p.y, width: p.width, height: p.height });

const quits: QuitOutcome[] = [];
let tmpRoot = "";

async function runDesktopScenarios(): Promise<void> {
  const dataDir = join(tmpRoot, "data");
  const port = await freePort();
  let session: Session | null = null;
  let passwordSet = false;
  let s6ok = false;
  let game: FakeApp | null = null;
  let other: FakeApp | null = null;

  // ------------------------------------------------------------- S6 ---
  try {
    game = await launchFakeApp("F1_25.exe");
    other = await launchFakeApp("raceiq-e2e-other.exe");
    session = await launchHost(dataDir, port);
    // The desktop app's main window takes the foreground on launch; overlays show only over the game.
    await bringToFront(game);
    await sleep(500);
    const clearBefore = screenPixel(CLEAR_POINT.x, CLEAR_POINT.y);
    const api = new Api(session.origin);
    passwordSet = await api.setPassword(PASSWORD);
    const put = await api.putLayout(layoutBase([fuel]));
    check(put.status === 200, `PUT layout -> ${put.status} ${JSON.stringify(put.json)}`);
    const start = await api.call("POST", "/api/overlays/host/start");
    check(start.status === 200, `POST start -> ${start.status} ${JSON.stringify(start.json)}`);
    await waitFor("host state running", async () => (await api.host()).state === "running", 30_000, 200);
    await waitFor("one visible canvas window", () => overlaysOf(session!).length === 1, 15_000);
    await waitFor("locked canvas window", () => has(overlaysOf(session!)[0]?.exStyle ?? 0, WS_EX_TRANSPARENT), 5000);
    const canvas = overlaysOf(session)[0]!;
    expectCanvasWindow(canvas, "locked");
    // The canvas page must stay see-through where no widget is drawn (no sign-in page, no backdrop).
    await sleep(3000);
    const clearAfter = screenPixel(CLEAR_POINT.x, CLEAR_POINT.y);
    check(clearAfter === clearBefore, `canvas is not transparent: pixel 0x${clearBefore.toString(16)} became 0x${clearAfter.toString(16)}`);

    // A second enabled placement is drawn by the same window.
    check((await api.putLayout(layoutBase([fuel, delta]))).status === 200, "PUT layout with 2 placements failed");
    await sleep(1500);
    check(canvasWindowsOf(session).length === 1, `second placement changed canvas window count to ${canvasWindowsOf(session).length}`);
    check(overlaysOf(session).length === 1, "canvas window not visible with 2 placements");
    check(overlaysOf(session)[0]!.hwnd === canvas.hwnd, "second placement recreated the canvas window");
    check(extraOverlayWindows(session).length === 0, "per-widget or editor windows exist");
    await api.call("POST", "/api/overlays/host/start");
    await sleep(1500);
    check(canvasWindowsOf(session).length === 1, "second start changed canvas window count");
    check(overlaysOf(session)[0]?.hwnd === canvas.hwnd, "second start recreated the canvas window");
    check((await api.host()).state === "running", "state not running after second start");

    // Disabling every placement hides the window while the host keeps running.
    check(
      (await api.putLayout(layoutBase([{ ...fuel, enabled: false }, { ...delta, enabled: false }]))).status === 200,
      "PUT disabling all placements failed",
    );
    await waitFor("canvas hidden with no enabled placement", () => overlaysOf(session!).length === 0, 5000);
    check(canvasWindowsOf(session).length === 1, "canvas window destroyed instead of hidden");
    check((await api.host()).state === "running", "host not running after disabling all placements");
    check((await api.putLayout(layoutBase([fuel, delta]))).status === 200, "PUT re-enabling placements failed");
    await waitFor("canvas shown again", () => overlaysOf(session!).length === 1, 5000);
    s6ok = true;
    record(
      "S6",
      "Start: ONE borderless topmost layered click-through canvas over all monitors; extra placements add no window; disabling all hides it",
      "PASS",
      passwordSet ? "dashboard password set" : "auth setup refused; ran without dashboard password",
    );

    // ---------------------------------------------------------- S10 ---
    try {
      await bringToFront(other);
      await waitFor("canvas hidden while another app is in front", () => overlaysOf(session!).length === 0, 3000);
      check((await api.host()).state === "running", "hiding the canvas changed the host state");
      await bringToFront(game);
      await waitFor("canvas shown with the game in front", () => overlaysOf(session!).length === 1, 3000);
      record("S10", "Canvas hides when another app is in front and returns with the game", "PASS");
    } catch (error) {
      record("S10", "Overlays follow the game's foreground state", "FAIL", String(error));
      await bringToFront(game);
    }

    // ----------------------------------------------------------- S7 ---
    try {
      check(s6ok, "S6 did not pass");
      const edit = await api.call("POST", "/api/overlays/host/editing", { editing: true });
      check(edit.status === 200 && edit.json?.editing === true, `editing true -> ${edit.status}`);
      await waitFor("canvas captures the mouse while editing", () => {
        const found = overlaysOf(session!);
        return found.length === 1 && !has(found[0]!.exStyle, WS_EX_TRANSPARENT);
      }, 5000);
      expectCanvasWindow(overlaysOf(session)[0]!, "editing");
      check(canvasWindowsOf(session).length === 1, "more than one canvas window while editing");
      await sleep(1000);
      check(extraOverlayWindows(session).length === 0, "toolbar or per-widget window exists while editing");
      await bringToFront(other);
      await sleep(750);
      check(overlaysOf(session).length === 1, "canvas hid while editing with another app in front");
      await bringToFront(game);

      // Layout edits go through the HTTP API.
      const movedFuel: Placement = { ...fuel, x: fuel.x + 60, y: fuel.y + 40 };
      check((await api.putLayout(layoutBase([movedFuel, delta]))).status === 200, "PUT moved layout failed");
      const movedStored = (await api.layout()).placements.find((p) => p.id === fuel.id);
      check(movedStored && sameRect(boundsOf(movedStored), boundsOf(movedFuel)), "moved bounds not stored");
      check(canvasWindowsOf(session).length === 1 && overlaysOf(session).length === 1, "layout edit changed the canvas window");

      // Closing the canvas while editing ends edit mode; the window stays.
      user32.PostMessageW(overlaysOf(session)[0]!.hwnd, WM_CLOSE, 0n, 0n);
      await waitFor("closing the canvas ends editing", async () => (await api.host()).editing === false, 5000);
      check(canvasWindowsOf(session).length === 1, "canvas window gone after WM_CLOSE while editing");
      await waitFor("click-through restored after WM_CLOSE", () => {
        const found = overlaysOf(session!);
        return found.length === 1 && has(found[0]!.exStyle, WS_EX_TRANSPARENT);
      }, 5000);
      expectCanvasWindow(overlaysOf(session)[0]!, "locked");
      await bringToFront(game);

      // Editing can be re-entered and left through the API.
      check((await api.call("POST", "/api/overlays/host/editing", { editing: true })).status === 200, "editing true (again) failed");
      await waitFor("canvas captures the mouse again", () => {
        const found = overlaysOf(session!);
        return found.length === 1 && !has(found[0]!.exStyle, WS_EX_TRANSPARENT);
      }, 5000);
      const lock = await api.call("POST", "/api/overlays/host/editing", { editing: false });
      check(lock.status === 200 && lock.json?.editing === false, `editing false -> ${lock.status}`);
      await waitFor("locked canvas", () => has(overlaysOf(session!)[0]?.exStyle ?? 0, WS_EX_TRANSPARENT), 5000);
      expectCanvasWindow(overlaysOf(session)[0]!, "locked");

      check((await api.putLayout(layoutBase([movedFuel, { ...delta, enabled: false }]))).status === 200, "PUT disabling placement failed");
      await sleep(1000);
      check(overlaysOf(session).length === 1, "canvas hid while one placement is still enabled");

      const q1 = await quitHost(session);
      quits.push(q1);
      check(q1.hostExitCode !== null, q1.detail);
      session = await launchHost(dataDir, port);
      await bringToFront(game);
      const api2 = new Api(session.origin);
      if (passwordSet) await api2.login(PASSWORD);
      await waitFor("remembered overlays auto-start", async () => (await api2.host()).state === "running", 30_000, 200);
      const back = await waitFor("canvas window after restart", () => {
        const found = overlaysOf(session!);
        return found.length === 1 ? found : null;
      }, 15_000);
      expectCanvasWindow(back[0]!, "locked");
      const stored = await api2.layout();
      const storedFuel = stored.placements.find((p) => p.id === fuel.id);
      check(storedFuel && sameRect(boundsOf(storedFuel), boundsOf(movedFuel)), "moved bounds not persisted across restart");
      check(stored.placements.find((p) => p.id === delta.id)?.enabled === false, "disabled flag not persisted");
      record("S7", "Edit mode captures mouse with one window and no toolbar; API edits persist; WM_CLOSE ends editing; restart keeps layout and auto-starts", "PASS");
    } catch (error) {
      record("S7", "Edit mode / layout edit / WM_CLOSE / restart", "FAIL", String(error));
    }
  } catch (error) {
    if (!results.some((r) => r.id === "S6")) record("S6", "Start creates the overlay canvas window", "FAIL", String(error));
    if (!results.some((r) => r.id === "S7")) record("S7", "Edit mode / layout edit / WM_CLOSE / restart", "NOT-RUN", "S6 failed");
  }

  // ------------------------------------------------------------- S8 ---
  try {
    const live = sessions.at(-1);
    let outcome = quits.at(-1);
    if (live && live.proc.exitCode === null && quits.length < 2) {
      const before = overlaysOf(live).length;
      if (before > 0) {
        outcome = await quitHost(live);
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
  for (const proc of fakeApps) if (proc.exitCode === null) proc.kill();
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
