import { dlopen } from "bun:ffi";
import { execFile } from "node:child_process";
import { closeSync, createReadStream, openSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function gameWindow(): Promise<{ hwnd: string; title: string }> {
  if (process.platform !== "win32") throw new Error("Live AC EVO window capture requires Windows");
  // Process.MainWindowHandle selects a visible, unowned top-level window belonging to that process.
  const script = `
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $windows = @(Get-Process -Name AssettoCorsaEVO -ErrorAction SilentlyContinue | ForEach-Object {
      $handle = $_.MainWindowHandle.ToInt64()
      $title = $_.MainWindowTitle
      if ($handle -ne 0 -and $title) { @{ hwnd = $handle.ToString(); title = $title } }
    })
    ConvertTo-Json -InputObject $windows -Compress
  `;
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
  const windows = JSON.parse(stdout.trim()) as { hwnd: string; title: string }[];
  if (windows.length !== 1) {
    throw new Error(`Expected one visible Assetto Corsa EVO window, found ${windows.length}. Use windowed/borderless mode.`);
  }
  return windows[0]!;
}

function watchStopKeys(stop: () => void): () => void {
  const user32 = dlopen("user32.dll", { GetAsyncKeyState: { args: ["i32"], returns: "i16" } });
  const wasFlowing = process.stdin.readableFlowing;
  const enter = (data: Buffer | string) => { if (data.includes("\r") || data.includes("\n")) stop(); };
  process.stdin.on("data", enter).resume();
  const timer = setInterval(() => { if (user32.symbols.GetAsyncKeyState(0x79) & 0x8000) stop(); }, 50);
  console.log("Recording. Press F10 in game or Enter here to stop.");
  return () => {
    clearInterval(timer);
    process.stdin.off("data", enter);
    if (!wasFlowing) process.stdin.pause();
    user32.close();
  };
}

export async function verifyFrames(log: string, video: string, start: number, end: number, signal: AbortSignal): Promise<number[]> {
  const timestamps: number[] = [];
  const lines = createInterface({ input: createReadStream(log, { encoding: "utf8", signal }), crlfDelay: Infinity });
  let gapCount = 0, maxGap = 0;
  let atQuit: number | undefined;
  for await (const line of lines) {
    if (line.startsWith("[q] command received.")) atQuit ??= timestamps.length;
    const match = /\bn:\s*(\d+)\s+pts:\s*(-?\d+)\b/.exec(line);
    if (!match) continue;
    const pts = Number(match[2]);
    const ms = pts / 1000;
    const prev = timestamps.at(-1);
    if (Number(match[1]) !== timestamps.length || !Number.isSafeInteger(pts) || ms < start - 1000 || ms > end + 1000 || (prev !== undefined && ms < prev)) {
      throw new Error(`Invalid frame sequence or wall clock; see ${log}`);
    }
    if (prev !== undefined && ms - prev >= 100) {
      gapCount++;
      maxGap = Math.max(maxGap, ms - prev);
    }
    timestamps.push(ms);
  }
  if (!timestamps.length) throw new Error(`No video frame wall clocks; see ${log}`);
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", video], {
    signal, windowsHide: true, maxBuffer: Math.max(65536, timestamps.length * 32),
  });
  // Packets can arrive in decode order. Compare presentation times at the encoder's millisecond precision.
  const packets = stdout.trim() ? stdout.trim().split(/\r?\n/).map(s => s.trim() ? Number(s) * 1000 : NaN).sort((a, b) => a - b) : [];
  // showinfo can observe an in-flight input after interactive quit that never becomes an encoded packet.
  // Only discard a post-quit suffix; every retained packet must still match its timestamp below.
  if (packets.length > 0 && atQuit !== undefined && packets.length >= atQuit && packets.length < timestamps.length) {
    timestamps.length = packets.length;
  }
  if (packets.length !== timestamps.length) throw new Error(`Video has ${packets.length} packets for ${timestamps.length} frame timestamps; see ${log}`);
  for (let i = 0; i < packets.length; i++) {
    const elapsed = timestamps[i]! - timestamps[0]!;
    if (!Number.isFinite(packets[i]) || Math.abs(packets[i]! - packets[0]! - elapsed) > 1.001) {
      throw new Error(`Video packet PTS does not match frame ${i}; see ${log}`);
    }
  }
  if (gapCount) console.warn(`Capture warning: ${gapCount} frame gaps >=100 ms; longest ${(maxGap / 1000).toFixed(2)}s. Playback preserves these gaps.`);
  return timestamps;
}

export async function captureVideo(hwnd: string, folder: string, seconds: number | undefined, signal: AbortSignal): Promise<number[]> {
  signal.throwIfAborted();
  if (!/^[1-9]\d*$/.test(hwnd)) throw new Error("A nonzero decimal window handle is required");
  if (seconds !== undefined && (!Number.isFinite(seconds) || seconds <= 0)) throw new Error("Capture duration must be positive");
  const video = join(folder, "video.mkv"), log = join(folder, "capture.log");
  const source = `gfxcapture=hwnd=${hwnd}:max_framerate=30:capture_cursor=0:width=-2:height=-2`;
  // Trim on actual elapsed PTS before logging so no discarded frame can acquire a pose.
  const trim = seconds === undefined ? "" : `trim=duration=${seconds},`;
  // Stamp delivery on the telemetry clock without reading the D3D11 texture back to RAM.
  const filter = `${source},settb=1/1000000,setpts=time(0)*1000000,${trim}showinfo=checksum=0,setpts=PTS-STARTPTS[video]`;
  const start = Date.now();
  const fd = openSync(log, "w");
  try {
    const child = Bun.spawn(["ffmpeg", "-hide_banner", "-nostats", "-n", "-filter_complex", filter,
      "-map", "[video]", "-an", "-fps_mode", "passthrough", "-enc_time_base", "1:1000", "-c:v", "h264_nvenc",
      "-preset", "p4", "-cq", "16", "-pix_fmt", "d3d11", video], { stdin: "pipe", stderr: fd, stdout: "ignore", windowsHide: true });
    let watchdog: NodeJS.Timeout | undefined, forceStop: NodeJS.Timeout | undefined;
    let unwatch: (() => void) | undefined, timedOut = false, stopping = false;
    const kill = () => { if (child.exitCode === null) child.kill("SIGKILL"); };
    const stop = () => {
      if (stopping || child.exitCode !== null) return;
      stopping = true;
      console.log("Finalizing recording. Waiting for FFmpeg to flush the encoder and close the video.");
      child.stdin.write("q\n");
      void Promise.resolve(child.stdin.flush()).catch(error => console.error("FFmpeg stop request:", error));
    };
    const killOnAbort = () => {
      forceStop ??= setTimeout(kill, 15000);
      stop();
    };
    try {
      if (signal.aborted) killOnAbort();
      signal.addEventListener("abort", killOnAbort, { once: true });
      if (!signal.aborted && seconds === undefined) unwatch = watchStopKeys(stop);
      else if (!signal.aborted) {
        // A silent WGC source never reaches trim's EOF. Bound wall time, including encoder startup and drain.
        const deadline = performance.now() + seconds! * 1000 + 15_000;
        watchdog = setInterval(() => { if (!timedOut && performance.now() >= deadline) { timedOut = true; killOnAbort(); } }, 250);
      }
      const code = await child.exited;
      signal.throwIfAborted();
      if (timedOut) throw new Error(`Timed out waiting for ${seconds}s of window video; see ${log}`);
      if (code !== 0) throw new Error(`FFmpeg capture failed (${code}); see ${log}`);
    } finally {
      signal.removeEventListener("abort", killOnAbort);
      clearInterval(watchdog);
      clearTimeout(forceStop);
      unwatch?.();
      kill();
      await child.exited;
    }
  } finally { closeSync(fd); }
  return verifyFrames(log, video, start, Date.now(), signal);
}
