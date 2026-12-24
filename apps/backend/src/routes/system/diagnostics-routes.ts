import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { arch, platform, release, type as osType, cpus, networkInterfaces, totalmem, freemem, uptime as osUptime } from "node:os";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { createZip } from "@raceiq/backend-core/archive/bounded-unzip";

import { lapDetector } from "@raceiq/backend-core/telemetry/live-pipeline";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { IS_COMPILED, ROOT_DIR, USER_DATA_DIR } from "@raceiq/runtime-config/paths";
import { udpListener } from "../../runtime/udp-listener";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { getRunningGame } from "@raceiq/backend-core/games/running-game";
import { getCurrentDetectedGame } from "@raceiq/backend-core/games/packet-dispatch";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { client as dbClient, DB_PATH } from "@raceiq/db";
import { collectDiagnosticChatContext, type DiagnosticChatSnapshot } from "@raceiq/assistant/ai/chat-agent";
import { formatDiagnosticRecord, log, readRecentLogText } from "@raceiq/backend-core/runtime/logger";
import { normalizeDiagnostic } from "@raceiq/assistant/ai/diagnostic-logging";
import { APP_VERSION } from "@raceiq/shared/platform/runtime/app-version";

const DB_DIR = dirname(DB_PATH);
const SIDECAR_LOG_MAX_BYTES = 256 * 1024;

function readLogTail(path: string): Uint8Array | null {
  let fd: number;
  try { fd = openSync(path, "r"); } catch { return null; }
  try {
    const size = statSync(path).size;
    const length = Math.min(size, SIDECAR_LOG_MAX_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return buffer;
  } finally {
    closeSync(fd);
  }
}

function sidecarLogs(): Record<string, Uint8Array> {
  const sources: Record<string, string> = {
    "crash.log": join(USER_DATA_DIR, "crash.log"),
    "launcher.log": join(USER_DATA_DIR, "launcher.log"),
  };
  // bootstrap.ts falls back to the exe directory when the data directory is not writable.
  if (IS_COMPILED) sources["crash-install-dir.log"] = join(dirname(process.execPath), "crash.log");
  const files: Record<string, Uint8Array> = {};
  for (const [name, path] of Object.entries(sources)) {
    const content = readLogTail(path);
    if (content) files[name] = content;
  }
  return files;
}


const ClientLogSchema = z.object({
  level: z.enum(["debug", "info", "warn", "error"]).default("error"),
  scope: z.string().max(64),
  message: z.string().max(4000),
  occurredAtMs: z.number().int().min(0).max(8_640_000_000_000_000),
  source: z.string().max(1000).optional(),
  detail: z.unknown().optional(),
});

function latestAiError(logs: string): string | null {
  let latest: string | null = null;
  for (const line of logs.split("\n")) {
    const separator = line.indexOf("\t");
    if (separator === -1) continue;
    try {
      const record = JSON.parse(line.slice(separator + 1)) as Record<string, unknown>;
      if (record.event !== "llm-error") continue;
      const error = record.error;
      if (typeof error === "string") latest = error;
      else if (error && typeof error === "object" && "message" in error) {
        latest = String(error.message);
      }
    } catch {
      // Ignore non-structured retained log lines.
    }
  }
  return latest;
}

function parseBrowserMemory(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = parseFloat(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function summarizeChatThreads(snapshot: DiagnosticChatSnapshot) {
  return snapshot.threads.map(({ thread, messages }) => {
    const id = thread && typeof thread === "object" && "id" in thread ? String(thread.id) : "unknown";
    const updatedAt = thread && typeof thread === "object" && "updatedAt" in thread ? String(thread.updatedAt ?? "") : "";
    return { threadId: id, messages: messages.length, updatedAt };
  });
}

function buildChatLines(snapshot: DiagnosticChatSnapshot, exportTime: string): string[] {
  const lines = ["=== RaceIQ AI conversation context ==="];
  for (const item of snapshot.threads) {
    lines.push(formatDiagnosticRecord({
      ...normalizeDiagnostic({
        event: "ai-chat-thread",
        thread: item.thread,
        systemPrompt: item.systemPrompt,
        systemPromptUnavailable: item.systemPromptUnavailable,
        messageCount: item.messages.length,
      }) as Record<string, unknown>,
      level: "info",
      time: exportTime,
      service: "raceiq/export",
      msg: "AI chat thread",
    }).trimEnd());
    for (const message of item.messages) {
      lines.push(formatDiagnosticRecord({
        ...normalizeDiagnostic({ event: "ai-chat-message", message }) as Record<string, unknown>,
        level: "info",
        time: exportTime,
        service: "raceiq/export",
        msg: "AI chat message",
      }).trimEnd());
    }
  }
  return lines;
}

async function collectDbStats() {
  const stats = { dbSizeMB: null as number | null, sessionCount: null as number | null, lapCount: null as number | null };
  try {
    if (existsSync(DB_PATH)) {
      stats.dbSizeMB = Math.round(statSync(DB_PATH).size / 1024 / 1024 * 100) / 100;
    }
    const sessionResult = await dbClient.execute("SELECT COUNT(*) as count FROM sessions");
    stats.sessionCount = Number(sessionResult.rows[0]?.count) || 0;
    const lapResult = await dbClient.execute("SELECT COUNT(*) as count FROM laps");
    stats.lapCount = Number(lapResult.rows[0]?.count) || 0;
  } catch {}
  return stats;
}

interface HardwareInfo {
  cpuUsagePercent: number | null;
  gpuName: string | null;
  gpuUsagePercent: number | null;
  networkType: string | null;
  linkSpeedMbps: number | null;
  powerMode: string | null;
  installDriveType: string | null;
  dataDriveType: string | null;
}

function emptyHardware(): HardwareInfo {
  return {
    cpuUsagePercent: null,
    gpuName: null,
    gpuUsagePercent: null,
    networkType: null,
    linkSpeedMbps: null,
    powerMode: null,
    installDriveType: null,
    dataDriveType: null,
  };
}

/** Network type from OS interfaces; fallback when the adapter probe yields nothing. */
function detectNetworkType(): string | null {
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    const active = addrs?.find((a) => !a.internal && a.family === "IPv4");
    if (active) {
      const lower = name.toLowerCase();
      return lower.includes("wi-fi") || lower.includes("wifi") || lower.includes("wlan") ? "WiFi" : "Ethernet";
    }
  }
  return null;
}

function driveProbe(dir: string): string {
  return `try{$dl=([System.IO.Path]::GetPathRoot('${dir.replace(/'/g, "''")}'))[0];$p=Get-Partition -DriveLetter $dl -ErrorAction Stop;$d=Get-PhysicalDisk -DeviceNumber $p.DiskNumber -ErrorAction Stop;$d.MediaType}catch{'Unknown'}`;
}

// One PowerShell process for every probe: each spawn costs ~0.5-1s of startup.
// Each probe is isolated in its own try/catch and returns its raw text output.
function buildHardwareScript(): string {
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    "function T($b){try{$r=(& $b | Out-String).Trim()}catch{$r=''};if($null -eq $r){''}else{$r}}",
    "$o=[ordered]@{}",
    "$o.cpu=T{(Get-CimInstance Win32_Processor).LoadPercentage}",
    "$o.gpu=T{Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name}",
    "$o.nv=T{nvidia-smi --query-gpu=utilization.gpu --format=csv,noheader,nounits}",
    "$o.counter=''",
    "if($o.nv -notmatch '^[+-]?\\d'){$o.counter=T{(Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage').CounterSamples | Measure-Object -Property CookedValue -Sum | Select-Object -ExpandProperty Sum}}",
    "$o.net=T{Get-NetAdapter | Where-Object {$_.Status -eq 'Up'} | Select-Object -First 1 Name,LinkSpeed | Format-List}",
    "$o.power=T{powercfg /getactivescheme}",
    `$o.installDrive=T{${driveProbe(ROOT_DIR)}}`,
    `$o.dataDrive=T{${driveProbe(DB_DIR)}}`,
    "$o | ConvertTo-Json -Compress",
  ].join(";");
}

function runHardwareScript(): Record<string, unknown> {
  try {
    const proc = Bun.spawnSync(["powershell", "-NoProfile", "-Command", buildHardwareScript()]);
    return JSON.parse(proc.stdout.toString().trim()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function parseCpuUsage(raw: string): number | null {
  const pct = parseInt(raw, 10);
  return Number.isNaN(pct) ? null : pct;
}

/** First discrete GPU; integrated ones are skipped. */
function parseGpuName(raw: string): string | null {
  if (!raw) return null;
  const gpus = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return gpus.find((g) => !(/integrated|radeon.*graphics$/i.test(g))) ?? gpus[0] ?? null;
}

/** nvidia-smi first, falling back to the perf counter. */
function parseGpuUsage(nv: string, counter: string): number | null {
  const nvPct = parseInt(nv, 10);
  if (!Number.isNaN(nvPct)) return nvPct;
  const cPct = Math.round(parseFloat(counter));
  return Number.isNaN(cPct) ? null : cPct;
}

function parseNetworkType(netOut: string): string | null {
  const match = netOut.match(/Name\s*:\s*(.+)/);
  if (!match) return null;
  const n = match[1].trim().toLowerCase();
  return n.includes("wi-fi") || n.includes("wifi") || n.includes("wireless") ? "WiFi" : "Ethernet";
}

function parseLinkSpeedMbps(netOut: string): number | null {
  const linkMatch = netOut.match(/LinkSpeed\s*:\s*(.+)/);
  if (!linkMatch) return null;
  const m = linkMatch[1].trim().match(/([\d.]+)\s*(Gbps|Mbps)/i);
  if (!m) return null;
  return m[2].toLowerCase() === "gbps" ? Math.round(parseFloat(m[1]) * 1000) : Math.round(parseFloat(m[1]));
}

/** Output format: "GUID: {guid}  (Scheme Name)". */
function parsePowerMode(raw: string): string | null {
  const match = raw.match(/\(([^)]+)\)\s*$/);
  return match ? match[1].trim() : null;
}

function installKind(): "tauri" | "docker" | "server" {
  if (process.env.RACEIQ_DESKTOP === "1") return "tauri";
  return process.env.RACEIQ_DOCKER_BUILD === "1" ? "docker" : "server";
}

function probeWindowsHardware(): HardwareInfo {
  const probe = runHardwareScript();
  const str = (key: string) => (typeof probe[key] === "string" ? (probe[key] as string) : "");
  const netOut = str("net");
  return {
    cpuUsagePercent: parseCpuUsage(str("cpu")),
    gpuName: parseGpuName(str("gpu")),
    gpuUsagePercent: parseGpuUsage(str("nv"), str("counter")),
    networkType: parseNetworkType(netOut),
    linkSpeedMbps: parseLinkSpeedMbps(netOut),
    powerMode: parsePowerMode(str("power")),
    installDriveType: str("installDrive") || null,
    dataDriveType: str("dataDrive") || null,
  };
}

/** Detects the game from the UDP packets being parsed, then falls back to the process list. */
function findDetectedGame() {
  const udpGameId = udpListener.gameId;
  return getCurrentDetectedGame() ?? (udpGameId ? getServerGame(udpGameId) : null) ?? getRunningGame();
}

export const diagnosticsRoutes = new Hono()
  /**
   * POST /api/client-log — sink for browser-side errors.
   *
   * The file logger only captures the server console, so anything thrown in the
   * React AI panels stays in devtools and never reaches the diagnostics export.
   * The client posts here so user-reported chat failures are in `logs.txt`.
   */
  .post("/api/client-log", zValidator("json", ClientLogSchema), async (c) => {
    const { level, scope, message, detail, occurredAtMs, source } = c.req.valid("json");
    if (scope === "console" && message.startsWith("[vite]")) return c.json({ ok: true });
    const record = { clientOccurredAt: new Date(occurredAtMs).toISOString(), clientScope: scope, clientSource: source, clientDetail: detail };
    const line = `[Client/${scope}] ${message}`;
    log[level](record, line);
    return c.json({ ok: true });
  })
  .get("/api/diagnostics", async (c) => {
    let logs = "";

    const session = lapDetector.session;
    const runningGame = findDetectedGame();
    const settings = loadSettings();

    // Browser details from query parameters
    const browserName = c.req.query("browserName") || "Unknown";
    const browserVersion = c.req.query("browserVersion") || "Unknown";
    const browserEngine = c.req.query("browserEngine") || "Unknown";
    const browserUA = c.req.query("browserUA") || "";

    const browserMemoryMB = parseBrowserMemory(c.req.query("browserMemory"));

    // Server process memory usage
    const memUsage = process.memoryUsage();
    const serverMemoryMB = Math.round(memUsage.heapUsed / 1024 / 1024);
    const chatSnapshot = await collectDiagnosticChatContext();
    const chatThreads = summarizeChatThreads(chatSnapshot);
    const chatMessageCount = chatSnapshot.messageCount;
    const chatCollectionError = chatSnapshot.error;
    if (chatCollectionError) log.error({ event: "ai-chat-export-error", error: chatCollectionError }, "ai-chat-export-error");
    const exportTime = new Date().toISOString();
    const chatLines = buildChatLines(chatSnapshot, exportTime);
    const recentLogs = readRecentLogText();
    const chatError = latestAiError(recentLogs) ?? chatCollectionError;
    logs = `${recentLogs}${recentLogs.endsWith("\n") ? "" : "\n"}${chatLines.join("\n")}\n`;
    const { dbSizeMB, sessionCount, lapCount } = await collectDbStats();
    const hardware = platform() === "win32" ? probeWindowsHardware() : emptyHardware();
    const { cpuUsagePercent, gpuName, gpuUsagePercent, linkSpeedMbps, powerMode, installDriveType, dataDriveType } = hardware;
    const networkType = hardware.networkType ?? detectNetworkType();

    const diagnostics = {
      app: {
        version: APP_VERSION,
        installKind: installKind(),
        compiled: IS_COMPILED,
        installDir: ROOT_DIR,
        installDriveType,
        dataDir: DB_DIR,
        dataDriveType,
        bunVersion: typeof Bun !== "undefined" ? Bun.version : null,
      },
      browser: {
        name: browserName,
        version: browserVersion,
        engine: browserEngine,
        userAgent: browserUA,
        memoryUsedMB: browserMemoryMB,
      },
      system: {
        os: osType(),
        platform: platform(),
        arch: arch(),
        osRelease: release(),
        powerMode,
        cpu: cpus()[0]?.model ?? null,
        cpuCores: cpus().length,
        cpuUsagePercent,
        gpu: gpuName,
        gpuUsagePercent,
        network: networkType,
        linkSpeedMbps,
        totalMemoryMB: Math.round(totalmem() / 1024 / 1024),
        freeMemoryMB: Math.round(freemem() / 1024 / 1024),
        uptimeSec: Math.round(osUptime()),
      },
      server: {
        udpPort: udpListener.port,
        udpReceiving: udpListener.receiving,
        packetsPerSec: udpListener.packetsPerSec,
        droppedPackets: udpListener.droppedPackets,
        connectedClients: wsManager.connectedClients,
        memoryHeapUsedMB: serverMemoryMB,
        database: {
          sizeMB: dbSizeMB,
          sessionCount,
          lapCount,
        },
        detectedGame: runningGame
          ? { id: runningGame.id, name: runningGame.shortName }
          : null,
        currentSession: session
          ? {
              id: session.sessionId,
              carId: session.carId,
              trackId: session.trackId,
            }
          : null,
      },
      settings: {
        udpPort: settings.udpPort,
        unit: settings.unit,
        wsRefreshRate: settings.wsRefreshRate,
        aiAnalysis: {
          provider: settings.aiProvider,
          model: settings.aiModel,
        },
        aiChat: {
          provider: settings.chatProvider,
          model: settings.chatModel,
        },
      },
      chat: {
        messageCount: chatMessageCount,
        error: chatError,
        collectionError: chatCollectionError,
        threads: chatThreads,
      },
      generatedAt: new Date().toISOString(),
    };

    const zip = await createZip({
      "diagnostics.json": JSON.stringify(diagnostics, null, 2),
      "logs.txt": logs,
      ...sidecarLogs(),
    });

    return new Response(Buffer.from(zip), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="raceiq-diagnostics.zip"`,
      },
    });
  });
