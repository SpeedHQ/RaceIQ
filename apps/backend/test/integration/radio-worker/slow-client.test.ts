import { expect, test } from "bun:test";
import { once } from "node:events";
import { connect } from "node:net";
import { RADIO_AUDIO_DIRECT_PATH, RADIO_AUDIO_PACKET_BYTES } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { RadioClients } from "../../../src/radio-worker/clients";
import { startRadioSocket } from "../../../src/radio-worker/socket";

const PACKETS = 20_000;

function maskedTextFrame(text: string): Buffer {
  const payload = Buffer.from(text);
  return Buffer.concat([Buffer.from([0x81, 0x80 | payload.length, 0, 0, 0, 0]), payload]);
}

test("a client that stops reading loses packets instead of building a backlog", async () => {
  const changed = Promise.withResolvers<void>();
  const clients = new RadioClients(() => changed.resolve());
  const radio = startRadioSocket({ hosts: ["127.0.0.1"], mainHttpPort: 3117, clients, authorize: async () => null });
  const socket = connect(radio.port, "127.0.0.1");
  let received = 0;
  try {
    await once(socket, "connect");
    socket.write(`GET ${RADIO_AUDIO_DIRECT_PATH}?client=desktop HTTP/1.1\r\nHost: 127.0.0.1:${radio.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
    await once(socket, "data");
    socket.on("data", (chunk: Buffer) => { received += chunk.byteLength; });
    socket.write(maskedTextFrame(JSON.stringify({ type: "audio-ready", ready: true })));
    await changed.promise;

    socket.pause();
    for (let sent = 0; sent < PACKETS; sent++) {
      clients.send(new Uint8Array(RADIO_AUDIO_PACKET_BYTES));
      if (sent % 100 === 0) await Bun.sleep(0);
    }
    received = 0;
    socket.resume();
    let seen = -1;
    while (seen !== received) {
      seen = received;
      await Bun.sleep(200);
    }
    expect(received).toBeLessThan((PACKETS * RADIO_AUDIO_PACKET_BYTES) / 2);

    received = 0;
    clients.send(new Uint8Array(RADIO_AUDIO_PACKET_BYTES));
    await once(socket, "data");
    expect(clients.listening).toBe(true);
  } finally {
    socket.destroy();
    await radio.stop();
  }
}, 20_000);
