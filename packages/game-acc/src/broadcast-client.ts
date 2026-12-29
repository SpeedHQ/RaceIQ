import dgram from "node:dgram";
import { encodeAccBroadcastEntryListRequest, encodeAccBroadcastRegistration, encodeAccBroadcastUnregister } from "@raceiq/capture-formats/acc/broadcast-protocol";
import { AccBroadcastState, applyAccBroadcastEvent } from "@raceiq/capture-formats/acc/broadcast-state";
import { AccBroadcastCaptureBuffer, accBroadcastCapture } from "./broadcast-capture";
import type { AccBroadcastMessage } from "@raceiq/shared/telemetry/acc-broadcast";

type DatagramSocket = {
  connect(port: number, address: string, callback?: () => void): void;
  send(message: Uint8Array, callback?: (error: Error | null) => void): void;
  on(event: string, listener: (message: Buffer) => void): void;
  close(callback?: () => void): void;
};

interface AccBroadcastClientOptions {
  host?: string;
  port?: number;
  displayName?: string;
  connectionPassword?: string;
  commandPassword?: string;
  realtimeIntervalMs?: number;
  now?: () => number;
  state?: AccBroadcastState;
  capture?: AccBroadcastCaptureBuffer;
  socketFactory?: () => DatagramSocket;
}

type RegistrationResult = Extract<AccBroadcastMessage, { type: "registration-result" }>;

/** Silence that ends a connection: 5 s at first, then 5, 10 and 30 s after each reconnect that brings no session. */
const SILENCE_LIMITS_MS = [5_000, 5_000, 10_000, 30_000];

/** Explicit options win over the environment, which wins over ACC's defaults. */
function connectionSettings(options: AccBroadcastClientOptions) {
  return {
    host: options.host ?? process.env.ACC_BROADCAST_HOST ?? "127.0.0.1",
    port: options.port ?? Number(process.env.ACC_BROADCAST_PORT ?? 9000),
    connectionPassword: options.connectionPassword ?? process.env.ACC_BROADCAST_PASSWORD ?? "",
    commandPassword: options.commandPassword ?? process.env.ACC_BROADCAST_COMMAND_PASSWORD ?? "",
  };
}

export class AccBroadcastClient {
  private readonly options: Required<Omit<AccBroadcastClientOptions, "state" | "capture" | "socketFactory">> & Pick<AccBroadcastClientOptions, "capture" | "socketFactory">;
  /** Decides only when to ask for the entry list. Frames get their opponents from the capture. */
  private readonly state: AccBroadcastState;
  private socket: DatagramSocket | null = null;
  private connectPromise: Promise<void> | null = null;
  private registered = false;
  private registrationConnectionId: number | null = null;
  private lastEntryListRequestAt = -Infinity;
  private generation = 0;
  private lastMessageAt = -Infinity;
  private silentReconnects = 0;
  private reportedRejection: string | null = null;

  constructor(options: AccBroadcastClientOptions = {}) {
    this.options = {
      ...connectionSettings(options),
      displayName: options.displayName ?? "RaceIQ",
      realtimeIntervalMs: options.realtimeIntervalMs ?? 100,
      now: options.now ?? Date.now,
      capture: options.capture,
      socketFactory: options.socketFactory,
    };
    this.state = options.state ?? new AccBroadcastState({ now: this.options.now });
  }

  /** Repeat while ACC runs: this also retries a registration and replaces a connection that went silent. */
  async start(): Promise<void> {
    if (this.connectPromise) {
      await this.connectPromise;
      this.retryRegistration();
      return;
    }
    if (this.isServerSilent()) {
      this.silentReconnects++;
      void this.disconnect().catch(() => {});
    }
    if (this.socket) {
      this.retryRegistration();
      return;
    }
    const generation = ++this.generation;
    const socket = this.options.socketFactory?.() ?? dgram.createSocket("udp4");
    this.socket = socket;
    this.recordLifecycle("socket-open");
    socket.on("message", (payload) => {
      if (this.isCurrent(socket, generation)) this.receiveDatagram(payload, socket, generation);
    });
    const connectGate = Promise.withResolvers<void>();
    socket.on("error", () => {
      if (!this.isCurrent(socket, generation)) return;
      this.recordLifecycle("socket-error");
      void this.disconnect().catch(() => {});
      connectGate.reject(new Error("ACC broadcast socket error"));
    });
    socket.on("close", () => {
      if (!this.isCurrent(socket, generation)) return;
      this.recordLifecycle("socket-close");
      this.forgetConnection();
    });
    socket.connect(this.options.port, this.options.host, connectGate.resolve);
    const pending = connectGate.promise.then(() => {
      if (!this.isCurrent(socket, generation)) {
        socket.close();
        return;
      }
      this.sendRegistration(socket);
    }).finally(() => {
      if (this.connectPromise === pending) this.connectPromise = null;
    });
    this.connectPromise = pending;
    return pending;
  }

  private isCurrent(socket: DatagramSocket, generation: number): boolean {
    return this.socket === socket && this.generation === generation;
  }

  /** ACC sends updates all the time once it accepts a client, and UDP reports no lost connection. */
  private isServerSilent(): boolean {
    const limit = SILENCE_LIMITS_MS[Math.min(this.silentReconnects, SILENCE_LIMITS_MS.length - 1)]!;
    return this.registered && this.options.now() - this.lastMessageAt >= limit;
  }

  private recordLifecycle(kind: "socket-open" | "socket-close" | "socket-error"): void {
    this.state.setSocketConnected(kind === "socket-open");
    if (this.options.capture?.recordLifecycle(kind, this.options.now()).overflowed) this.state.markMalformed("capture-overflow");
  }

  private receiveDatagram(payload: Buffer, socket: DatagramSocket, generation: number): void {
    const at = this.options.now();
    if (this.options.capture?.recordDatagram(payload, at).overflowed) {
      this.state.markMalformed("capture-overflow");
      this.requestEntryListIfReady(socket, generation);
      // Overflow can discard the original socket/registration evidence.
      // Reconnect through the native supervisor so recovery records both again.
      void this.disconnect().catch(() => {});
      return; // Overflow marker replaces this datagram in the canonical stream.
    }
    const message = applyAccBroadcastEvent(this.state, { sequence: 0, receivedAtMs: at, kind: "datagram", payload });
    if (message) this.lastMessageAt = at;
    if (message?.type === "registration-result") {
      this.completeRegistration(message, socket, generation);
      return;
    }
    if (message?.type === "realtime-update") this.silentReconnects = 0;
    const isUnknownCar = message?.type === "realtime-car-update" && !this.state.hasEntry(message.carIndex);
    if (isUnknownCar || this.state.needsEntryList()) this.requestEntryListIfReady(socket, generation);
  }

  private completeRegistration(result: RegistrationResult, socket: DatagramSocket, generation: number): void {
    if (!result.success) {
      this.registered = false;
      this.registrationConnectionId = null;
      if (this.reportedRejection !== result.error) console.warn(`[ACC Broadcast] ACC refused the connection: ${result.error}`);
      this.reportedRejection = result.error;
      return;
    }
    this.reportedRejection = null;
    if (this.registered) return;
    this.registered = true;
    this.registrationConnectionId = result.connectionId;
    this.lastEntryListRequestAt = -Infinity;
    this.sendEntryListRequest(socket, generation);
  }

  private retryRegistration(): void {
    if (this.socket && !this.registered) this.sendRegistration(this.socket);
  }

  private sendRegistration(socket: DatagramSocket): void {
    socket.send(encodeAccBroadcastRegistration(this.options.displayName, this.options.connectionPassword, this.options.realtimeIntervalMs, this.options.commandPassword));
  }
  private sendEntryListRequest(socket: DatagramSocket, generation: number): void {
    if (!this.registered || !this.isCurrent(socket, generation) || this.registrationConnectionId === null) return;
    this.lastEntryListRequestAt = this.options.now();
    socket.send(encodeAccBroadcastEntryListRequest(this.registrationConnectionId));
  }

  private requestEntryListIfReady(socket: DatagramSocket, generation: number): void {
    if (this.options.now() - this.lastEntryListRequestAt < 1_000) return;
    this.sendEntryListRequest(socket, generation);
  }


  async stop(): Promise<void> {
    this.silentReconnects = 0;
    await this.disconnect();
  }

  private forgetConnection(): void {
    this.generation += 1;
    this.connectPromise = null;
    this.socket = null;
    this.registered = false;
    this.registrationConnectionId = null;
    this.lastEntryListRequestAt = -Infinity;
  }

  private async disconnect(): Promise<void> {
    const { socket, registrationConnectionId } = this;
    this.forgetConnection();
    if (!socket) return;
    if (registrationConnectionId !== null) {
      try {
        socket.send(encodeAccBroadcastUnregister(registrationConnectionId), () => {});
      } catch {
        // A socket that cannot send must still close.
      }
    }
    this.recordLifecycle("socket-close");
    const { promise: closed, resolve } = Promise.withResolvers<void>();
    socket.close(resolve);
    await closed;
  }
}

export const accBroadcastClient = new AccBroadcastClient({ capture: accBroadcastCapture });
