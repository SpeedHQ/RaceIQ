import { expect, test } from "bun:test";
import { AccBroadcastState } from "@raceiq/capture-formats/acc/broadcast-state";
import { AccBroadcastClient } from "@raceiq/game-acc/broadcast-client";

function fakeSocket(connects: boolean) {
  const handlers: Record<string, (value: Buffer) => void> = {};
  return {
    handlers,
    connect: (_port: number, _host: string, callback?: () => void) => {
      if (connects) callback?.();
      else queueMicrotask(() => handlers.error?.(Buffer.alloc(0)));
    },
    send: () => {},
    on: (event: string, listener: (value: Buffer) => void) => { handlers[event] = listener; },
    close: (callback?: () => void) => callback?.(),
  };
}

test("start() after a failed connect reconnects instead of hanging", async () => {
  const sockets = [fakeSocket(false), fakeSocket(true)];
  const client = new AccBroadcastClient({ state: new AccBroadcastState(), socketFactory: () => sockets.shift()! });
  await expect(client.start()).rejects.toThrow();
  await client.start();
  expect(sockets).toHaveLength(0);
  await client.stop();
});
