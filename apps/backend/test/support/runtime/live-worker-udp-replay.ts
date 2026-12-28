import { createSocket, type Socket } from "node:dgram";
import { once } from "node:events";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { Effect } from "effect";

export const LOOPBACK = "127.0.0.1";
const SENDER = "udp-sender";

interface DatagramBatch {
  port: number;
  /** Datagrams the game sends together. */
  frames: Uint8Array[][];
  /** As fast as the socket takes them when null. */
  framesPerSecond: number | null;
}

export async function bindUdp(port: number): Promise<Socket> {
  const socket = createSocket("udp4");
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  socket.on("error", reject);
  socket.bind(port, LOOPBACK, resolve);
  await promise;
  return socket;
}

export async function closeUdp(socket: Socket): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  socket.close(resolve);
  await promise;
}

async function freeUdpPort(): Promise<number> {
  const socket = await bindUdp(0);
  const { port } = socket.address();
  await closeUdp(socket);
  return port;
}

/** Another program can take a free port before `bind` does, so a taken port is replaced by a new one. */
export function bindFreeUdpPort(bind: (port: number) => Promise<unknown>): Promise<number> {
  const attempt = Effect.tryPromise({
    try: async () => {
      const port = await freeUdpPort();
      await bind(port);
      return port;
    },
    catch: (error) => error,
  });
  return Effect.runPromise(Effect.retry(attempt, { times: 4, while: (error) => String(error).includes("EADDRINUSE") }));
}

/** Sends datagrams from its own thread, so blocking the main thread does not pause the game. */
export function startUdpSender() {
  const thread = new Worker(new URL(import.meta.url), { workerData: SENDER });
  return {
    async send(port: number, frames: readonly (readonly Buffer[])[], framesPerSecond: number | null = null): Promise<void> {
      // A Buffer can be a view of the whole recording, which a message would copy in full.
      const batch: DatagramBatch = { port, framesPerSecond, frames: frames.map((frame) => frame.map((datagram) => new Uint8Array(datagram))) };
      const sent = once(thread, "message");
      thread.postMessage(batch);
      await sent;
    },
    close: () => thread.terminate(),
  };
}

async function sendBatch(socket: Socket, { port, frames, framesPerSecond }: DatagramBatch): Promise<void> {
  const startedAt = performance.now();
  for (const [index, frame] of frames.entries()) {
    if (framesPerSecond !== null) {
      const waitMs = startedAt + (index * 1_000) / framesPerSecond - performance.now();
      if (waitMs > 0) await Bun.sleep(waitMs);
    }
    for (const datagram of frame) {
      const { promise, resolve } = Promise.withResolvers<void>();
      socket.send(datagram, port, LOOPBACK, () => resolve());
      await promise;
    }
  }
}

if (workerData === SENDER) {
  const socket = createSocket("udp4");
  // Nothing listens while a crashed worker restarts; Windows can report that here.
  socket.on("error", () => {});
  parentPort!.on("message", (batch: DatagramBatch) => {
    void sendBatch(socket, batch).then(() => parentPort!.postMessage("sent"));
  });
}
