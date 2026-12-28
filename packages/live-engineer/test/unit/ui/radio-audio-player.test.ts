import { afterEach, beforeEach, expect, spyOn, test, vi } from "bun:test";
import { RADIO_AUDIO_FORMAT_MESSAGE, RADIO_AUDIO_PACKET_BYTES } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { createRadioAudioPlayer } from "../../../ui/audio/radio-audio-player";

const MAIN = "ws://192.168.1.4:3117/api/live-engineer/audio?client=browser";
const DIRECT = "ws://192.168.1.4:53140/audio?client=browser";

class FakeSocket {
  readyState: number = WebSocket.OPEN;
  binaryType = "blob";
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  readonly ready: boolean[] = [];
  readonly url: string;
  constructor(url: string) { this.url = url; }
  send(data: string) { this.ready.push((JSON.parse(data) as { ready: boolean }).ready); }
  close() { this.readyState = WebSocket.CLOSED; }
  drop() {
    this.readyState = WebSocket.CLOSED;
    this.onclose?.();
  }
  json(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
  packet(sample = 0) { this.onmessage?.({ data: new Int16Array(RADIO_AUDIO_PACKET_BYTES / 2).fill(sample).buffer }); }
}

interface FakeSource { start: number; stopped: boolean; buffer: { channels: Float32Array[] } | null }

function harness({ pageProtocol = "http:", state = "running" as AudioContextState } = {}) {
  const sockets: FakeSocket[] = [];
  const sources: FakeSource[] = [];
  const gestures = new EventTarget();
  const context = {
    state,
    currentTime: 0,
    destination: {},
    onstatechange: null as (() => void) | null,
    resume: async () => { change("running"); },
    close: async () => { context.state = "closed"; },
    createBuffer: (channels: number, frames: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(frames));
      return { channels: data, getChannelData: (channel: number) => data[channel] };
    },
    createBufferSource: () => {
      const source = { start: Number.NaN, stopped: false, buffer: null } as FakeSource;
      sources.push(source);
      return {
        set buffer(value: FakeSource["buffer"]) { source.buffer = value; },
        connect() {},
        start: (at: number) => { source.start = at; },
        stop: () => { source.stopped = true; },
      };
    },
  };
  const change = (next: AudioContextState) => {
    context.state = next;
    context.onstatechange?.();
  };
  const player = createRadioAudioPlayer({
    url: MAIN.replace(/\?.*/, ""),
    pageProtocol,
    gestures,
    createContext: () => context as unknown as AudioContext,
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
  });
  const starts = () => sources.filter((source) => !source.stopped).map((source) => Math.round(source.start * 1000));
  return { player, sockets, sources, gestures, context, change, starts };
}

const endpoint = (port: number | null) => ({ type: "audio-endpoint", protocolVersion: 1, port });

function relayed() {
  const setup = harness();
  const main = setup.sockets[0]!;
  main.json(endpoint(null));
  main.json(RADIO_AUDIO_FORMAT_MESSAGE);
  return { ...setup, main };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

test("decodes interleaved 16-bit packets", () => {
  const { main, sources } = relayed();
  const samples = new Int16Array(RADIO_AUDIO_PACKET_BYTES / 2);
  samples.set([16_384, -32_768, 0, 8_192]);
  main.onmessage?.({ data: samples.buffer });
  const [left, right] = sources[0]!.buffer!.channels;
  expect([left![0], left![1], right![0], right![1]]).toEqual([0.5, 0, -1, 0.25]);
});

test("a single packet starts 40 ms after it arrives", () => {
  const { main, starts, context } = relayed();
  main.packet();
  expect(starts()).toEqual([40]);
  context.currentTime = 0.035;
  main.packet();
  expect(starts()).toEqual([40, 60]);
});

test("40 ms of buffered audio starts at once, and again after running dry", () => {
  const { main, starts, context } = relayed();
  main.packet();
  main.packet();
  expect(starts()).toEqual([10, 30]);
  main.packet();
  expect(starts()).toEqual([10, 30, 50]);
  context.currentTime = 1;
  main.packet();
  expect(starts().at(-1)).toBe(1_040);
});

test("more than 120 ms of buffered audio is cut to the newest 40 ms", () => {
  const { main, starts, sources } = relayed();
  for (let index = 0; index < 5; index += 1) main.packet(index);
  expect(starts()).toHaveLength(5);
  main.packet(5);
  expect(starts()).toEqual([10, 30]);
  const heard = sources.filter((source) => !source.stopped).map((source) => Math.round(source.buffer!.channels[0]![0]! * 32_768));
  expect(heard).toEqual([4, 5]);
});

test("moves to the direct socket and closes the main one only once the direct one is usable", () => {
  const { sockets, starts } = harness();
  const [main] = sockets;
  expect(main!.url).toBe(MAIN);
  main!.json(endpoint(53_140));
  main!.json(RADIO_AUDIO_FORMAT_MESSAGE);
  const direct = sockets[1]!;
  expect(direct.url).toBe(DIRECT);
  expect(main!.readyState).toBe(WebSocket.OPEN);
  direct.json(RADIO_AUDIO_FORMAT_MESSAGE);
  expect(direct.ready).toEqual([true]);
  expect(main!.readyState).toBe(WebSocket.CLOSED);
  direct.packet();
  expect(starts()).toHaveLength(1);
  vi.advanceTimersByTime(10_000);
  expect(sockets).toHaveLength(2);
  expect(direct.readyState).toBe(WebSocket.OPEN);
});

test.each(["refused", "silent"])("stays on the main socket when the direct port is %s", (failure) => {
  const { sockets, starts } = harness();
  const main = sockets[0]!;
  main.json(endpoint(53_140));
  main.json(RADIO_AUDIO_FORMAT_MESSAGE);
  if (failure === "refused") sockets[1]!.drop();
  else vi.advanceTimersByTime(1_000);
  expect(sockets[1]!.readyState).toBe(WebSocket.CLOSED);
  main.packet();
  expect(starts()).toHaveLength(1);
  vi.advanceTimersByTime(10_000);
  expect(sockets).toHaveLength(2);
  expect(main.readyState).toBe(WebSocket.OPEN);
});

test("never opens the direct socket without a port or from a secure page", () => {
  expect(relayed().sockets).toHaveLength(1);
  const secure = harness({ pageProtocol: "https:" });
  secure.sockets[0]!.json(endpoint(53_140));
  expect(secure.sockets).toHaveLength(1);
});

test("reports not ready while autoplay is blocked and ready after a gesture", async () => {
  const { sockets, gestures, change, sources } = harness({ state: "suspended" });
  const main = sockets[0]!;
  expect(main.ready).toEqual([]);
  main.json(RADIO_AUDIO_FORMAT_MESSAGE);
  main.packet();
  expect(main.ready).toEqual([false]);
  expect(sources).toHaveLength(0);
  gestures.dispatchEvent(new Event("pointerdown"));
  await Promise.resolve();
  expect(main.ready).toEqual([false, true]);
  change("suspended");
  gestures.dispatchEvent(new Event("keydown"));
  await Promise.resolve();
  expect(main.ready).toEqual([false, true, false, true]);
});

test("reconnects from 250 ms up to 5 s and starts over after a working connection", () => {
  const { sockets } = harness();
  for (const delay of [250, 500, 1_000, 2_000, 4_000, 5_000, 5_000]) {
    const count = sockets.length;
    sockets.at(-1)!.drop();
    vi.advanceTimersByTime(delay - 1);
    expect(sockets).toHaveLength(count);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(count + 1);
  }
  sockets.at(-1)!.json(RADIO_AUDIO_FORMAT_MESSAGE);
  sockets.at(-1)!.drop();
  const count = sockets.length;
  vi.advanceTimersByTime(250);
  expect(sockets).toHaveLength(count + 1);
});

test("an unsupported protocol version is logged and ends the connection", () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { sockets, context } = harness();
    sockets[0]!.json({ ...endpoint(53_140), protocolVersion: 2 });
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.readyState).toBe(WebSocket.CLOSED);
    expect(context.state).toBe("closed");
    expect(log).toHaveBeenCalledTimes(1);
  } finally {
    log.mockRestore();
  }
});

test("dispose closes both sockets, stops audio and cancels every timer", () => {
  const { player, sockets, starts, context, gestures } = harness();
  sockets[0]!.json(endpoint(53_140));
  sockets[0]!.json(RADIO_AUDIO_FORMAT_MESSAGE);
  sockets[0]!.packet();
  player.dispose();
  expect(sockets.map((socket) => socket.readyState)).toEqual([WebSocket.CLOSED, WebSocket.CLOSED]);
  expect(starts()).toEqual([]);
  expect(context.state).toBe("closed");
  gestures.dispatchEvent(new Event("pointerdown"));
  vi.advanceTimersByTime(60_000);
  expect(sockets).toHaveLength(2);
  expect(context.state).toBe("closed");
});

test("dispose while waiting to reconnect opens no new socket", () => {
  const { player, sockets } = harness();
  sockets[0]!.drop();
  player.dispose();
  vi.advanceTimersByTime(60_000);
  expect(sockets).toHaveLength(1);
});
