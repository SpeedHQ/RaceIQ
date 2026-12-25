import { expect, test } from "bun:test";
import { buildLiveSocketUrl, createLiveSocketClient, isSupersededFrame } from "client/src/hooks/live-socket";

test("the live socket uses the /ws host on plain pages only", () => {
  expect(buildLiveSocketUrl("ws://192.168.1.4:3117/ws?radio=1", "http:", 51234)).toBe("ws://192.168.1.4:51234/ws");
  expect(buildLiveSocketUrl("wss://race.example/ws", "https:", 51234)).toBeNull();
  expect(buildLiveSocketUrl("ws://race.localhost:3117/ws", "https:", 51234)).toBeNull();
});

test("only frames older than the one shown are dropped", () => {
  expect(isSupersededFrame(null, { receivedAtMs: 5 })).toBe(false);
  expect(isSupersededFrame({ receivedAtMs: 1_000 }, { receivedAtMs: 990 })).toBe(true);
  expect(isSupersededFrame({ receivedAtMs: 1_000 }, { receivedAtMs: 1_000 })).toBe(false);
  expect(isSupersededFrame({ receivedAtMs: 3_600_000 }, { receivedAtMs: 1_000 })).toBe(false);
});

test("the client attaches, reconnects after a drop and stops when the port is withdrawn", async () => {
  let connections = 0;
  let current: Bun.ServerWebSocket<undefined> | undefined;
  const server = Bun.serve({
    port: 0,
    fetch: (request, host) => host.upgrade(request) ? undefined : new Response(null, { status: 426 }),
    websocket: { open(ws) { connections++; current = ws; ws.send(`frame ${connections}`); }, message() {} },
  });
  const events: string[] = [];
  const waiting: { event: string; resolve(): void }[] = [];
  const record = (event: string): void => {
    events.push(event);
    for (const waiter of waiting) if (waiter.event === event) waiter.resolve();
  };
  const seen = (event: string): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<void>();
    waiting.push({ event, resolve });
    if (events.includes(event)) resolve();
    return promise;
  };
  const socket = createLiveSocketClient({
    mainUrl: `ws://localhost:${server.port}/ws`,
    pageProtocol: "http:",
    onMessage: record,
    onAttachedChange: (attached) => record(attached ? "attached" : "detached"),
  });
  try {
    socket.advertise(server.port!);
    await seen("frame 1");
    current!.close();
    await seen("frame 2");
    expect(events).toEqual(["attached", "frame 1", "detached", "attached", "frame 2"]);
    socket.advertise(null);
    await Bun.sleep(700);
    expect(connections).toBe(2);
    expect(events.at(-1)).toBe("detached");
  } finally {
    socket.close();
    server.stop(true);
  }
});
