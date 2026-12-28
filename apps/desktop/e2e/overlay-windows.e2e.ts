/**
 * Game-overlay desktop E2E (scenarios S6-S9 of docs/plans/game-overlays-ui-plan.md).
 *
 * Drives the real Tauri host and real compiled backend and inspects the single
 * transparent overlay canvas window ("RaceIQ overlays") through the Win32 API (bun:ffi), not through the page.
 *
 * No other app or window is launched. With no game in front the canvas exists but stays hidden unless
 * editing, so S6 checks the hidden window's static properties and S7 checks the visible canvas in edit
 * mode. Foreground-driven show/hide is covered by the Rust unit test
 * `shown_while_editing_or_with_widgets_and_game_in_front`.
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
 * non-default SERVER_PORT.
 *
 * Not externally triggerable (reported NOT-RUN): forcing an overlay window-creation
 * failure and a host that never answers `apply`. Both are covered by the backend
 * host-channel unit tests (`failed`/`window-error` and the apply timeout).
 *
 * Exit code: 0 when nothing FAILed, 1 on any FAIL, 2 when prerequisites are missing.
 */
import { dlopen } from "bun:ffi";
import { JSCallback } from "bun:ffi";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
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
  keybd_event: { args: ["u8", "u8", "u32", "u64"], returns: "void" },
  GetSystemMetrics: { args: ["i32"], returns: "i32" },
  PostMessageW: { args: ["u64", "u32", "u64", "i64"], returns: "bool" },
  SetProcessDpiAwarenessContext: { args: ["i64"], returns: "bool" },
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

// Physical pixels everywhere: per-monitor-v2 awareness (-4).
user32.SetProcessDpiAwarenessContext(-4n);
const SM_CYSCREEN = 1;
/**
 * Bottom-left of the primary monitor: outside every test placement (all at y <= 320) and outside the
 * editor panel (top-centre), so only the edit-mode backdrop can change it.
 */
const CLEAR_POINT = { x: 200, y: user32.GetSystemMetrics(SM_CYSCREEN) - 200 } as const;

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
const WS_EX_NOACTIVATE = 0x08000000;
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

async function attemptProbe<T>(probe: () => T | Promise<T>): Promise<{ value?: T; error?: unknown }> {
  try {
    return { value: await probe() };
  } catch (error) {
    return { error };
  }
}

function failIfPastDeadline(deadline: number, what: string, timeoutMs: number, last: unknown): void {
  if (Date.now() <= deadline) return;
  throw new Error(`timeout (${timeoutMs}ms) waiting for ${what}${last ? `: ${String(last)}` : ""}`);
}

async function waitFor<T>(
  what: string,
  probe: () => T | Promise<T>,
  timeoutMs: number,
  intervalMs = 100,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    const attempt = await attemptProbe(probe);
    if (attempt.value) return attempt.value as NonNullable<T>;
    last = attempt.error ?? last;
    failIfPastDeadline(deadline, what, timeoutMs, last);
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
  hideHotkey: string;
  hideHotkeyRegistered: boolean;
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

const DISPLAYED_GAME_ID = "acc";
const SAVED_LAYOUT_ID = "overlay-windows-e2e";

/** No game runs during this suite, so the overlay displays the last game RaceIQ saw. */
function setLastSeenGame(dataDir: string): void {
  const path = join(dataDir, "settings.json");
  const settings = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, JSON.stringify({ ...settings, overlayLastGameId: DISPLAYED_GAME_ID }));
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

  async call<T = JsonBody>(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<{ status: number; json: T | null }> {
    const res = await fetch(`${this.origin}${path}`, {
      method,
      headers: this.headers(body === undefined ? extraHeaders : { "Content-Type": "application/json", ...extraHeaders }),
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
  layout = async (): Promise<Layout> => {
    const { layout } = (await this.call<{ layout: Layout | null }>("GET", "/api/overlays/displayed-layout")).json!;
    check(layout, "no overlay layout is displayed");
    return layout;
  };
  /** Saves the layout for the displayed game and makes it active. */
  putLayout = async (layout: Layout) => {
    const game = { "X-Game-Id": DISPLAYED_GAME_ID };
    const saved = await this.call("PUT", `/api/overlays/presets/${SAVED_LAYOUT_ID}`, { name: "Overlay windows E2E", layout }, game);
    return saved.status === 200 ? this.call("PUT", "/api/overlays/active-layout", { selection: SAVED_LAYOUT_ID }, game) : saved;
  };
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
    check(has(win.exStyle, WS_EX_NOACTIVATE), `canvas: expected NOACTIVATE while locked (H2), ${ex}`);
  } else {
    check(!has(win.exStyle, WS_EX_TRANSPARENT), `canvas: still click-through while editing, ${ex}`);
    check(!has(win.exStyle, WS_EX_NOACTIVATE), `canvas: NOACTIVATE set while editing, ${ex}`);
  }
}

interface QuitOutcome {
  hostExitCode: number | null;
  overlaysClosedFirst: boolean;
  backendExitCode: number | null;
  detail: string;
}

interface QuitTimings {
  overlaysGoneAt: number | null;
  backendGoneAt: number | null;
}

function openBackendHandle(backendPid: number | null): bigint {
  return backendPid ? kernel32.OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, backendPid) : 0n;
}

function isHandleSignaled(handle: bigint): boolean {
  return handle !== 0n && kernel32.WaitForSingleObject(handle, 0) === 0;
}

function noteOverlaysGone(timings: QuitTimings, session: Session, startOverlays: number, t0: number): void {
  if (timings.overlaysGoneAt === null && startOverlays > 0 && canvasWindowsOf(session).length === 0)
    timings.overlaysGoneAt = performance.now() - t0;
}

function noteBackendGone(timings: QuitTimings, backendHandle: bigint, t0: number): void {
  if (timings.backendGoneAt === null && isHandleSignaled(backendHandle)) timings.backendGoneAt = performance.now() - t0;
}

async function pollQuitTimings(session: Session, backendHandle: bigint, startOverlays: number): Promise<QuitTimings> {
  const timings: QuitTimings = { overlaysGoneAt: null, backendGoneAt: null };
  const deadline = Date.now() + 60_000;
  const t0 = performance.now();
  while (session.proc.exitCode === null && Date.now() < deadline) {
    noteOverlaysGone(timings, session, startOverlays, t0);
    noteBackendGone(timings, backendHandle, t0);
    await sleep(5);
  }
  noteBackendGone(timings, backendHandle, t0);
  return timings;
}

function closeBackendHandle(handle: bigint, backendGone: boolean): number | null {
  if (handle === 0n) return null;
  const code = new Uint32Array(1);
  const exited = kernel32.GetExitCodeProcess(handle, code) && backendGone;
  kernel32.CloseHandle(handle);
  return exited ? code[0]! : null;
}

const formatMs = (value: number | null, fallback: string): string => value?.toFixed(0) ?? fallback;

function overlaysClosedBeforeBackend({ overlaysGoneAt, backendGoneAt }: QuitTimings, startOverlays: number): boolean {
  return startOverlays > 0 && overlaysGoneAt !== null && (backendGoneAt === null || overlaysGoneAt <= backendGoneAt);
}

function quitDetail(timings: QuitTimings, startOverlays: number): string {
  return `overlays gone at ${formatMs(timings.overlaysGoneAt, "never")}ms, backend gone at ${formatMs(timings.backendGoneAt, "n/a")}ms (of ${startOverlays} windows)`;
}

/** WM_CLOSE to the main window; records whether overlays vanish before the backend process exits. */
async function quitHost(session: Session): Promise<QuitOutcome> {
  const mainWindow = windowsOfProcess(session.pid).find((w) => w.title === "RaceIQ");
  check(mainWindow, "main RaceIQ window not found");
  const backendHandle = openBackendHandle(session.backendPid);
  const startOverlays = canvasWindowsOf(session).length;
  user32.PostMessageW(mainWindow.hwnd, WM_CLOSE, 0n, 0n);
  const timings = await pollQuitTimings(session, backendHandle, startOverlays);
  const backendExitCode = closeBackendHandle(backendHandle, timings.backendGoneAt !== null);
  if (session.proc.exitCode === null) {
    return {
      hostExitCode: null,
      overlaysClosedFirst: false,
      backendExitCode,
      detail: "host did not exit after WM_CLOSE (is 'keep running when closed' enabled in desktop-settings.json?)",
    };
  }
  return {
    hostExitCode: await session.proc.exited,
    overlaysClosedFirst: overlaysClosedBeforeBackend(timings, startOverlays),
    backendExitCode,
    detail: quitDetail(timings, startOverlays),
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

interface DesktopRun {
  dataDir: string;
  port: number;
  session: Session | null;
  passwordSet: boolean;
}
interface LiveHost {
  api: Api;
  session: Session;
}

const HOST_START_PATH = "/api/overlays/host/start";
const HOST_EDITING_PATH = "/api/overlays/host/editing";

const isCanvasClickThrough = (session: Session): boolean =>
  has(canvasWindowsOf(session)[0]?.exStyle ?? 0, WS_EX_TRANSPARENT);

function isCanvasCapturingMouse(session: Session): boolean {
  const found = overlaysOf(session);
  return found.length === 1 && !has(found[0]!.exStyle, WS_EX_TRANSPARENT);
}

function recordUnlessPresent(id: string, title: string, status: Status, note: string): void {
  if (!results.some((r) => r.id === id)) record(id, title, status, note);
}

async function startOverlayHost(run: DesktopRun): Promise<LiveHost> {
  const session = await launchHost(run.dataDir, run.port);
  run.session = session;
  const api = new Api(session.origin);
  run.passwordSet = await api.setPassword(PASSWORD);
  setLastSeenGame(run.dataDir);
  const put = await api.putLayout(layoutBase([fuel]));
  check(put.status === 200, `PUT layout -> ${put.status} ${JSON.stringify(put.json)}`);
  const start = await api.call("POST", HOST_START_PATH);
  check(start.status === 200, `POST start -> ${start.status} ${JSON.stringify(start.json)}`);
  await waitFor("host state running", async () => (await api.host()).state === "running", 30_000, 200);
  return { api, session };
}

async function awaitHiddenLockedCanvas({ session }: LiveHost): Promise<WinInfo> {
  const canvas = await waitFor("canvas window", () => canvasWindowsOf(session)[0], 15_000);
  await waitFor("locked canvas window", () => isCanvasClickThrough(session), 5000);
  check(canvasWindowsOf(session).length === 1, `expected one canvas window, found ${canvasWindowsOf(session).length}`);
  // No game is in front and the host is not editing: the window exists but is hidden.
  await sleep(1500);
  const locked = canvasWindowsOf(session)[0]!;
  check(locked.hwnd === canvas.hwnd, "canvas window was recreated");
  check(!locked.visible, "canvas visible with no game in front and not editing");
  expectCanvasWindow(locked, "locked");
  return canvas;
}

async function checkExtraPlacementAndRestart({ api, session }: LiveHost, canvas: WinInfo): Promise<void> {
  check((await api.putLayout(layoutBase([fuel, delta]))).status === 200, "PUT layout with 2 placements failed");
  await sleep(1500);
  check(canvasWindowsOf(session).length === 1, `second placement changed canvas window count to ${canvasWindowsOf(session).length}`);
  check(canvasWindowsOf(session)[0]!.hwnd === canvas.hwnd, "second placement recreated the canvas window");
  check(extraOverlayWindows(session).length === 0, "per-widget or editor windows exist");
  await api.call("POST", HOST_START_PATH);
  await sleep(1500);
  check(canvasWindowsOf(session).length === 1, "second start changed canvas window count");
  check(canvasWindowsOf(session)[0]?.hwnd === canvas.hwnd, "second start recreated the canvas window");
  check((await api.host()).state === "running", "state not running after second start");
}

async function checkDisableAllKeepsCanvas({ api, session }: LiveHost, canvas: WinInfo): Promise<void> {
  check(
    (await api.putLayout(layoutBase([{ ...fuel, enabled: false }, { ...delta, enabled: false }]))).status === 200,
    "PUT disabling all placements failed",
  );
  await sleep(1500);
  check(canvasWindowsOf(session).length === 1, "canvas window destroyed after disabling all placements");
  check(canvasWindowsOf(session)[0]!.hwnd === canvas.hwnd, "disabling all placements recreated the canvas window");
  check(!canvasWindowsOf(session)[0]!.visible, "canvas visible with no enabled placement");
  check((await api.host()).state === "running", "host not running after disabling all placements");
  check((await api.putLayout(layoutBase([fuel, delta]))).status === 200, "PUT re-enabling placements failed");
  await sleep(1000);
  check(canvasWindowsOf(session).length === 1 && canvasWindowsOf(session)[0]!.hwnd === canvas.hwnd, "re-enabling placements changed the canvas window");
}

async function runS6(run: DesktopRun): Promise<LiveHost> {
  const host = await startOverlayHost(run);
  const canvas = await awaitHiddenLockedCanvas(host);
  await checkExtraPlacementAndRestart(host, canvas);
  await checkDisableAllKeepsCanvas(host, canvas);
  record(
    "S6",
    "Start: ONE hidden (no game in front) borderless topmost layered click-through canvas spanning all monitors; extra placements and restarts add no window; disabling all keeps it",
    "PASS",
    run.passwordSet ? "dashboard password set" : "auth setup refused; ran without dashboard password",
  );
  return host;
}

const rgbChannels = (colorRef: number): number[] => [colorRef & 0xff, (colorRef >> 8) & 0xff, (colorRef >> 16) & 0xff];

/**
 * The edit page draws a 40% black backdrop over the screen, so a transparent canvas must darken
 * the pixel behind CLEAR_POINT to ~60% of its previous value per channel. A login page or any other
 * opaque page would not produce that.
 */
function expectBackdropDarkened(before: number, after: number): void {
  const beforeRgb = rgbChannels(before);
  const afterRgb = rgbChannels(after);
  const backdropOk = beforeRgb.every((v, i) => Math.abs(afterRgb[i]! - Math.round(v * 0.6)) <= 12);
  check(
    backdropOk,
    `edit backdrop not seen through the canvas: rgb [${beforeRgb}] became [${afterRgb}], expected ~[${beforeRgb.map((v) => Math.round(v * 0.6))}]`,
  );
}

async function checkEditBackdrop({ api, session }: LiveHost): Promise<void> {
  // Sampled right before editing starts: whatever is on screen behind the canvas at this point.
  const clearBefore = screenPixel(CLEAR_POINT.x, CLEAR_POINT.y);
  const edit = await api.call("POST", HOST_EDITING_PATH, { editing: true });
  check(edit.status === 200 && edit.json?.editing === true, `editing true -> ${edit.status}`);
  await waitFor("canvas shown and capturing the mouse while editing", () => isCanvasCapturingMouse(session), 5000);
  expectCanvasWindow(overlaysOf(session)[0]!, "editing");
  check(canvasWindowsOf(session).length === 1, "more than one canvas window while editing");
  await sleep(3000);
  expectBackdropDarkened(clearBefore, screenPixel(CLEAR_POINT.x, CLEAR_POINT.y));
  check(extraOverlayWindows(session).length === 0, "toolbar or per-widget window exists while editing");
}

async function checkApiLayoutEdit({ api, session }: LiveHost): Promise<Placement> {
  const movedFuel: Placement = { ...fuel, x: fuel.x + 60, y: fuel.y + 40 };
  check((await api.putLayout(layoutBase([movedFuel, delta]))).status === 200, "PUT moved layout failed");
  const movedStored = (await api.layout()).placements.find((p) => p.id === fuel.id);
  check(movedStored && sameRect(boundsOf(movedStored), boundsOf(movedFuel)), "moved bounds not stored");
  check(canvasWindowsOf(session).length === 1 && overlaysOf(session).length === 1, "layout edit changed the canvas window");
  return movedFuel;
}

async function awaitCanvasLocked(session: Session, clickThroughLabel: string, hiddenLabel: string): Promise<void> {
  await waitFor(clickThroughLabel, () => isCanvasClickThrough(session), 5000);
  await waitFor(hiddenLabel, () => !canvasWindowsOf(session)[0]?.visible, 5000);
  expectCanvasWindow(canvasWindowsOf(session)[0]!, "locked");
}

// Closing the canvas while editing ends edit mode; the window stays.
async function checkCloseEndsEditing({ api, session }: LiveHost): Promise<void> {
  user32.PostMessageW(overlaysOf(session)[0]!.hwnd, WM_CLOSE, 0n, 0n);
  await waitFor("closing the canvas ends editing", async () => (await api.host()).editing === false, 5000);
  check(canvasWindowsOf(session).length === 1, "canvas window gone after WM_CLOSE while editing");
  await awaitCanvasLocked(session, "click-through restored after WM_CLOSE", "canvas hidden again after editing");
}

// Editing can be re-entered and left through the API.
async function checkEditReentry({ api, session }: LiveHost, movedFuel: Placement): Promise<void> {
  check((await api.call("POST", HOST_EDITING_PATH, { editing: true })).status === 200, "editing true (again) failed");
  await waitFor("canvas captures the mouse again", () => isCanvasCapturingMouse(session), 5000);
  const lock = await api.call("POST", HOST_EDITING_PATH, { editing: false });
  check(lock.status === 200 && lock.json?.editing === false, `editing false -> ${lock.status}`);
  await awaitCanvasLocked(session, "locked canvas", "canvas hidden after leaving edit mode");
  check((await api.putLayout(layoutBase([movedFuel, { ...delta, enabled: false }]))).status === 200, "PUT disabling placement failed");
  await sleep(1000);
  check(canvasWindowsOf(session).length === 1, "canvas window changed while one placement is still enabled");
}

function expectPersistedLayout(stored: Layout, movedFuel: Placement): void {
  const storedFuel = stored.placements.find((p) => p.id === fuel.id);
  check(storedFuel && sameRect(boundsOf(storedFuel), boundsOf(movedFuel)), "moved bounds not persisted across restart");
  check(stored.placements.find((p) => p.id === delta.id)?.enabled === false, "disabled flag not persisted");
}

async function restartAndVerifyPersistence(run: DesktopRun, session: Session, movedFuel: Placement): Promise<void> {
  const outcome = await quitHost(session);
  quits.push(outcome);
  check(outcome.hostExitCode !== null, outcome.detail);
  const restarted = await launchHost(run.dataDir, run.port);
  run.session = restarted;
  const api = new Api(restarted.origin);
  if (run.passwordSet) await api.login(PASSWORD);
  await waitFor("remembered overlays auto-start", async () => (await api.host()).state === "running", 30_000, 200);
  const back = await waitFor("canvas window after restart", () => {
    const found = canvasWindowsOf(restarted);
    return found.length === 1 ? found : null;
  }, 15_000);
  expectCanvasWindow(back[0]!, "locked");
  expectPersistedLayout(await api.layout(), movedFuel);
}

const VK_MENU = 0x12;
const VK_1 = 0x31;
const KEYEVENTF_KEYUP = 0x2;

function pressAltDigitOne(): void {
  user32.keybd_event(VK_MENU, 0, 0, 0n);
  user32.keybd_event(VK_1, 0, 0, 0n);
  user32.keybd_event(VK_1, 0, KEYEVENTF_KEYUP, 0n);
  user32.keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, 0n);
}

async function pressAndAwaitEditing(api: LiveHost["api"], editing: boolean, press: string): Promise<void> {
  pressAltDigitOne();
  await waitFor(`editing ${editing} after the ${press} Alt+1 press`, async () => (await api.host()).editing === editing, 5_000, 100);
}

/**
 * HK3/HK4 as far as no game can be put in front: the default hotkey is registered with the host and
 * cycles shown → hidden → editing → shown. Starting in edit mode, presses end editing, hide (not
 * observable without a game in front, so editing stays off), then edit again.
 */
async function checkHideHotkey({ api, session }: LiveHost): Promise<void> {
  const status = await api.host();
  check(status.hideHotkey === "Alt+1", `default hide hotkey ${status.hideHotkey}`);
  check(status.hideHotkeyRegistered === true, "hide hotkey not registered while running");
  check(status.editing, "hide hotkey check expects edit mode");
  await pressAndAwaitEditing(api, false, "first");
  pressAltDigitOne();
  await sleep(750);
  check(!(await api.host()).editing, "second Alt+1 press (hide) entered edit mode");
  await pressAndAwaitEditing(api, true, "third");
  await waitFor("canvas captures the mouse after the third Alt+1 press", () => isCanvasCapturingMouse(session) || null, 5_000);
}

async function runS7(run: DesktopRun, host: LiveHost): Promise<void> {
  try {
    await checkEditBackdrop(host);
    await checkHideHotkey(host);
    record(
      "HK3",
      "Alt+1 is registered (hideHotkeyRegistered) and cycles edit → shown → hidden → edit",
      "PASS",
      "hide/show with a game in front not observable: no game process is launched",
    );
    const movedFuel = await checkApiLayoutEdit(host);
    await checkCloseEndsEditing(host);
    await checkEditReentry(host, movedFuel);
    await restartAndVerifyPersistence(run, host.session, movedFuel);
    record("S7", "Edit mode shows the canvas with a 40% backdrop, one window and no toolbar; API edits persist; WM_CLOSE ends editing; restart keeps layout and auto-starts", "PASS");
  } catch (error) {
    record("S7", "Edit mode / layout edit / WM_CLOSE / restart", "FAIL", String(error));
  }
}

async function runS6AndS7(run: DesktopRun): Promise<void> {
  try {
    const host = await runS6(run);
    await runS7(run, host);
  } catch (error) {
    recordUnlessPresent("S6", "Start creates the overlay canvas window", "FAIL", String(error));
    recordUnlessPresent("S7", "Edit mode / layout edit / WM_CLOSE / restart", "NOT-RUN", "S6 failed");
  }
}

function isQuitCandidate(live: Session | undefined): live is Session {
  return live !== undefined && live.proc.exitCode === null && quits.length < 2;
}

function expectCleanQuit(outcome: QuitOutcome): void {
  check(outcome.hostExitCode === 0, `host exit code ${outcome.hostExitCode}: ${outcome.detail}`);
  check(outcome.overlaysClosedFirst, `overlays did not close before backend exit: ${outcome.detail}`);
  check(outcome.backendExitCode === 0 || outcome.backendExitCode === null, `backend exit code ${outcome.backendExitCode}`);
}

async function runS8(): Promise<void> {
  try {
    const live = sessions.at(-1);
    if (isQuitCandidate(live) && canvasWindowsOf(live).length > 0) quits.push(await quitHost(live));
    check(quits.length > 0, "no graceful quit with running overlays was observed (earlier scenarios failed)");
    quits.forEach(expectCleanQuit);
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
}

async function runDesktopScenarios(): Promise<void> {
  const run: DesktopRun = { dataDir: join(tmpRoot, "data"), port: await freePort(), session: null, passwordSet: false };
  await runS6AndS7(run);
  await runS8();
  if (run.session?.proc.exitCode === null) killTree(run.session.pid);
}

function spawnStandaloneBackend(dataDir: string, port: number): { proc: Bun.Subprocess; output: { text: string } } {
  const env = baseEnv();
  env.DATA_DIR = dataDir;
  env.SERVER_PORT = String(port);
  const proc = Bun.spawn([distExe], { env, cwd: join(repoRoot, "dist"), stdout: "pipe", stderr: "pipe", stdin: "pipe" });
  standalone.proc = proc;
  const output = { text: "" };
  collect(proc.stdout as ReadableStream<Uint8Array>, output);
  collect(proc.stderr as ReadableStream<Uint8Array>, output);
  return { proc, output };
}

async function verifyStandaloneWithoutHost(proc: Bun.Subprocess, output: { text: string }, origin: string): Promise<void> {
  const api = new Api(origin);
  await waitFor("standalone backend", async () => {
    check(proc.exitCode === null, `backend exited early: ${output.text.slice(-600)}`);
    return (await fetch(`${origin}/api/auth/status`).catch(() => null))?.ok === true;
  }, 60_000, 300);
  check(await api.setPassword(PASSWORD), "auth setup refused on standalone backend");
  const status = await api.host();
  check(status.state === "unsupported", `state ${status.state}, expected unsupported`);
  check(status.reason === "no-desktop-host", `reason ${status.reason}, expected no-desktop-host`);
  const start = await api.call("POST", HOST_START_PATH);
  check(start.status === 409, `POST start -> ${start.status}, expected 409`);
  check(start.json?.error === "unsupported", `409 body ${JSON.stringify(start.json)}`);
}

async function stopStandaloneBackend(proc: Bun.Subprocess, dataDir: string): Promise<void> {
  try {
    // The standalone server shuts down gracefully on a `shutdown` line sent to its data-directory pipe.
    const socket = connect(readFileSync(join(dataDir, ".raceiq-server-pipe"), "utf8"));
    socket.on("error", () => {});
    socket.end("shutdown\n");
    await Promise.race([proc.exited, sleep(15_000)]);
  } catch {
    // server never wrote its pipe file
  }
  if (proc.exitCode === null) killTree(proc.pid);
}

async function runStandaloneScenario(): Promise<void> {
  const dataDir = join(tmpRoot, "standalone");
  const port = await freePort();
  const { proc, output } = spawnStandaloneBackend(dataDir, port);
  try {
    await verifyStandaloneWithoutHost(proc, output, `http://127.0.0.1:${port}`);
    record("S9", "Standalone raceiq.exe: host unsupported/no-desktop-host, start returns 409", "PASS");
  } catch (error) {
    record("S9", "Standalone raceiq.exe without desktop host", "FAIL", String(error));
  } finally {
    await stopStandaloneBackend(proc, dataDir);
  }
}

// ----------------------------------------------------------------- main ---
async function runGuarded(scenario: () => Promise<void>, onError: (error: unknown) => void): Promise<void> {
  try {
    await scenario();
  } catch (error) {
    onError(error);
  }
}

function exitIfDesktopRunning(): void {
  if (!isProcessRunning("raceiq-desktop.exe")) return;
  console.error("A RaceIQ desktop app is already running (single-instance lock). Quit it and re-run.");
  process.exit(2);
}

async function main(): Promise<void> {
  exitIfDesktopRunning();
  tmpRoot = mkdtempSync(join(tmpdir(), "raceiq-overlay-e2e-"));
  await runGuarded(runDesktopScenarios, (error) => record("S6", "Desktop scenarios", "FAIL", String(error)));
  await runGuarded(runStandaloneScenario, (error) =>
    recordUnlessPresent("S9", "Standalone raceiq.exe", "FAIL", String(error)),
  );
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
