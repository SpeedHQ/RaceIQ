import { createSocket, type Socket } from "node:dgram";
import { DEFAULT_GT7_UDP_PORT } from "@raceiq/shared/platform/runtime/display-settings";

interface GT7TransportConfig {
  port: number;
  mode: "relay" | "direct";
  heartbeat: Buffer;
  consoleAddress: string;
}

export function readGT7TransportConfig(env: NodeJS.ProcessEnv, configuredPort = DEFAULT_GT7_UDP_PORT): GT7TransportConfig {
  const mode = env.GT7_TELEMETRY_MODE ?? "relay";
  const port = env.GT7_UDP_PORT === undefined ? configuredPort : Number(env.GT7_UDP_PORT);
  const format = env.GT7_PACKET_FORMAT ?? "C";
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("GT7_UDP_PORT must be an integer between 1024 and 65535");
  if (mode !== "relay" && mode !== "direct") throw new Error("GT7_TELEMETRY_MODE must be relay or direct");
  if (mode === "direct" && !["A", "B", "~", "C"].includes(format)) throw new Error("GT7_PACKET_FORMAT must be A, B, ~, or C");
  return { port, mode, heartbeat: Buffer.from(format, "ascii"), consoleAddress: env.GT7_PS_IP ?? "255.255.255.255" };
}

async function bindGT7Socket(port: number, hostname: string, receive: (frame: Buffer) => void): Promise<Socket> {
  const socket = createSocket("udp4");
  socket.on("message", receive);
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.bind(port, hostname, () => { socket.off("error", reject); resolve(); });
    });
  } catch (error) {
    socket.close();
    throw error;
  }
  socket.on("error", error => console.error(`[GT7] UDP socket error: ${error.message}`));
  return socket;
}

function startHeartbeat(socket: Socket, config: GT7TransportConfig): ReturnType<typeof setInterval> {
  socket.setBroadcast(true);
  const send = () => socket.send(config.heartbeat, 33739, config.consoleAddress, error => {
    if (error) console.error(`[GT7] Heartbeat failed: ${error.message}`);
  });
  send();
  const timer = setInterval(send, 1600);
  timer.unref?.();
  return timer;
}

export class GT7Transport {
  private socket: Socket | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  async start(config: GT7TransportConfig, primary: Socket, hostname: string, receive: (frame: Buffer) => void): Promise<void> {
    const address = primary.address();
    const shared = typeof address !== "string" && address.port === config.port;
    const socket = shared ? primary : await bindGT7Socket(config.port, hostname, receive);
    this.socket = shared ? null : socket;
    if (config.mode === "direct") this.heartbeat = startHeartbeat(socket, config);
    console.log(`[GT7] ${config.mode} telemetry on ${hostname}:${config.port}; ${config.mode === "direct" ? "heartbeat enabled" : "heartbeat disabled"}`);
  }

  stop(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.socket?.close();
    this.socket = null;
  }
}
