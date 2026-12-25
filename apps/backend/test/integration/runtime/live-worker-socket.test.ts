import { expect, test } from "bun:test";
import { startLiveSocket } from "../../../src/live-worker/socket";

const upgrade = { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" };

test("the live socket applies the main server's access rules", async () => {
  const socket = await startLiveSocket({ mainHttpPort: 3117, authenticated: false, activeExperimentId: null, liveIssuesEnabled: false, inputs: { games: [], runningGameId: null, udp: null }, nativeSourceRevisionBuffer: new SharedArrayBuffer(4) });
  try {
    const url = `http://127.0.0.1:${socket.port}/ws`;
    expect((await fetch(url, { headers: { ...upgrade, Origin: "https://attacker.example" } })).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${socket.port}/api/laps`)).status).toBe(404);
    const opened = Promise.withResolvers<void>();
    const client = new WebSocket(url.replace("http", "ws"), { headers: { Origin: "http://127.0.0.1:3117" } } as unknown as string[]);
    client.onopen = () => opened.resolve();
    client.onerror = () => opened.reject(new Error("Same-origin client rejected"));
    await opened.promise;
    client.close();
  } finally {
    await socket.stop();
  }
});

test("the live socket rejects a foreign page when the dashboard uses sign-in", async () => {
  const socket = await startLiveSocket({ mainHttpPort: 3117, authenticated: true, activeExperimentId: null, liveIssuesEnabled: false, inputs: { games: [], runningGameId: null, udp: null }, nativeSourceRevisionBuffer: new SharedArrayBuffer(4) });
  try {
    expect((await fetch(`http://127.0.0.1:${socket.port}/ws`, { headers: { ...upgrade, Origin: "https://attacker.example" } })).status).toBe(403);
  } finally {
    await socket.stop();
  }
});
