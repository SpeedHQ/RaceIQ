import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createServer } from "node:net";

type Protocol = "tcp" | "udp";

interface HeldPort {
  port: number;
  release: () => Promise<void>;
}

const HOST = "127.0.0.1";

async function holdTcpPort(): Promise<HeldPort> {
  const server = createServer();
  server.listen(0, HOST);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected allocated TCP port");
  return {
    port: address.port,
    release: async () => {
      const closed = once(server, "close");
      server.close();
      await closed;
    },
  };
}

async function holdUdpPort(): Promise<HeldPort> {
  const socket = createSocket("udp4");
  socket.bind(0, HOST);
  await once(socket, "listening");
  return {
    port: socket.address().port,
    release: async () => {
      const closed = once(socket, "close");
      socket.close();
      await closed;
    },
  };
}

/**
 * Picks one loopback port per requested protocol. Windows reserves TCP and UDP ranges separately, so a port
 * free for TCP can still refuse a UDP bind. Every port stays bound until all are chosen, which keeps them distinct.
 */
export async function availablePorts<const T extends readonly Protocol[]>(...protocols: T): Promise<{ -readonly [K in keyof T]: number }> {
  const held: HeldPort[] = [];
  try {
    for (const protocol of protocols) held.push(await (protocol === "udp" ? holdUdpPort() : holdTcpPort()));
    return held.map(({ port }) => port) as { -readonly [K in keyof T]: number };
  } finally {
    await Promise.all(held.map(({ release }) => release()));
  }
}
