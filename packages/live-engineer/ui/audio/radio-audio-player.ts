import {
  RADIO_AUDIO_CHANNELS,
  RADIO_AUDIO_CLIENT_MAX_MS,
  RADIO_AUDIO_CLIENT_TARGET_MS,
  RADIO_AUDIO_DIRECT_PATH,
  RADIO_AUDIO_DIRECT_TIMEOUT_MS,
  RADIO_AUDIO_PACKET_BYTES,
  RADIO_AUDIO_PACKET_FRAMES,
  RADIO_AUDIO_PACKET_MS,
  RADIO_AUDIO_PROTOCOL_VERSION,
  RADIO_AUDIO_SAMPLE_RATE,
  isRadioAudioEndpointMessageV1,
  isRadioAudioFormatMessageV1,
  type RadioAudioReadyMessageV1,
} from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";

const PACKET_S = RADIO_AUDIO_PACKET_MS / 1000;
const TARGET_S = RADIO_AUDIO_CLIENT_TARGET_MS / 1000;
const MAX_S = RADIO_AUDIO_CLIENT_MAX_MS / 1000;
const TARGET_PACKETS = RADIO_AUDIO_CLIENT_TARGET_MS / RADIO_AUDIO_PACKET_MS;
/** The audio thread runs ahead of `currentTime`; a later start time keeps neighbouring packets from overlapping. */
const START_LEAD_S = 0.01;
const INITIAL_RETRY_MS = 250;
const MAX_RETRY_MS = 5_000;
// Touch only counts as a gesture once the finger lifts.
const GESTURES = ["pointerdown", "pointerup", "keydown"] as const;

interface ScheduledPacket {
  buffer: AudioBuffer;
  source: AudioBufferSourceNode;
  start: number;
}

/** Schedules packets back to back, 40 ms behind the stream and never more than 120 ms. */
class PacketScheduler {
  private readonly context: AudioContext;
  private scheduled: ScheduledPacket[] = [];
  private nextStart = 0;
  private primingUntil = 0;

  constructor(context: AudioContext) {
    this.context = context;
  }

  push(packet: ArrayBuffer): void {
    const now = this.context.currentTime;
    this.scheduled = this.scheduled.filter((entry) => entry.start + PACKET_S > now);
    if (this.nextStart <= now) {
      this.nextStart = now + TARGET_S;
      this.primingUntil = this.nextStart;
    }
    this.schedule(this.decode(packet));
    if (this.primingUntil > now + START_LEAD_S && this.scheduled.length >= TARGET_PACKETS) this.restart(this.scheduled.length);
    else if (this.nextStart - now > MAX_S) this.restart(TARGET_PACKETS);
  }

  clear(): void {
    for (const { source } of this.scheduled) source.stop();
    this.scheduled = [];
    this.nextStart = 0;
    this.primingUntil = 0;
  }

  /** Plays the newest packets from now on and drops everything older. */
  private restart(keep: number): void {
    const kept = this.scheduled.slice(-keep);
    this.clear();
    this.nextStart = this.context.currentTime + START_LEAD_S;
    for (const { buffer } of kept) this.schedule(buffer);
  }

  private decode(packet: ArrayBuffer): AudioBuffer {
    const samples = new Int16Array(packet);
    const buffer = this.context.createBuffer(RADIO_AUDIO_CHANNELS, RADIO_AUDIO_PACKET_FRAMES, RADIO_AUDIO_SAMPLE_RATE);
    for (let channel = 0; channel < RADIO_AUDIO_CHANNELS; channel += 1) {
      const output = buffer.getChannelData(channel);
      for (let frame = 0; frame < RADIO_AUDIO_PACKET_FRAMES; frame += 1) output[frame] = samples[frame * RADIO_AUDIO_CHANNELS + channel]! / 32768;
    }
    return buffer;
  }

  private schedule(buffer: AudioBuffer): void {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    source.start(this.nextStart);
    this.scheduled.push({ buffer, source, start: this.nextStart });
    this.nextStart += PACKET_S;
  }
}

/** The direct socket shares the main socket's host. Secure pages cannot open it because it has no TLS. */
function directUrl(mainUrl: string, pageProtocol: string, port: number): string | null {
  const url = new URL(mainUrl);
  if (pageProtocol === "https:" || url.protocol !== "ws:") return null;
  url.port = String(port);
  url.pathname = RADIO_AUDIO_DIRECT_PATH;
  return url.href;
}

function parseAudioMessage(data: string): { type?: unknown; protocolVersion?: unknown } | null {
  try {
    const message: { type?: unknown; protocolVersion?: unknown } | null = JSON.parse(data);
    return message?.type === "audio-endpoint" || message?.type === "audio-format" ? message : null;
  } catch {
    return null;
  }
}

interface RadioAudioPlayerOptions {
  /** Main audio socket without its query. */
  url: string;
  pageProtocol: string;
  createSocket?: (url: string) => WebSocket;
  createContext?: () => AudioContext;
  gestures?: EventTarget;
}

interface RadioAudioPlayer {
  dispose(): void;
}

/** Plays the backend's radio audio. Reconnects until it is disposed or the server speaks another protocol version. */
export function createRadioAudioPlayer({
  url,
  pageProtocol,
  createSocket = (target) => new WebSocket(target),
  // A context at the stream's rate resamples the whole output, not each packet, so packet edges stay silent.
  createContext = () => new AudioContext({ latencyHint: "interactive", sampleRate: RADIO_AUDIO_SAMPLE_RATE }),
  gestures = window,
}: RadioAudioPlayerOptions): RadioAudioPlayer {
  const mainUrl = `${url}?client=browser`;
  const context = createContext();
  const scheduler = new PacketScheduler(context);
  const formatted = new Set<WebSocket>();
  let main: WebSocket | null = null;
  let direct: WebSocket | null = null;
  let directTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryMs = INITIAL_RETRY_MS;
  let disposed = false;

  function reportReady(socket: WebSocket): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: "audio-ready", ready: context.state === "running" } satisfies RadioAudioReadyMessageV1));
  }

  function release(socket: WebSocket | null): void {
    if (!socket) return;
    formatted.delete(socket);
    if (socket === main) main = null;
    if (socket === direct) {
      direct = null;
      clearTimeout(directTimer);
    }
    socket.onmessage = null;
    socket.onclose = null;
    socket.close();
  }

  function lost(socket: WebSocket): void {
    release(socket);
    if (main || direct) return;
    scheduler.clear();
    retryTimer = setTimeout(connectMain, retryMs);
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
  }

  function acceptFormat(socket: WebSocket): void {
    retryMs = INITIAL_RETRY_MS;
    formatted.add(socket);
    reportReady(socket);
    if (socket === direct) {
      clearTimeout(directTimer);
      release(main);
    }
  }

  function handleText(socket: WebSocket, data: string): void {
    const message = parseAudioMessage(data);
    if (!message) return;
    if (message.protocolVersion !== RADIO_AUDIO_PROTOCOL_VERSION) {
      console.error(`[Radio] Unsupported audio protocol version ${String(message.protocolVersion)}`);
      dispose();
    } else if (isRadioAudioFormatMessageV1(message)) {
      acceptFormat(socket);
    } else if (socket === main && !direct && isRadioAudioEndpointMessageV1(message) && message.port !== null) {
      const target = directUrl(mainUrl, pageProtocol, message.port);
      if (target) connectDirect(target);
    }
  }

  function open(target: string): WebSocket {
    const socket = createSocket(target);
    socket.binaryType = "arraybuffer";
    socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (typeof data === "string") handleText(socket, data);
      else if (context.state === "running" && data.byteLength === RADIO_AUDIO_PACKET_BYTES) scheduler.push(data);
    };
    socket.onclose = () => lost(socket);
    return socket;
  }

  function connectMain(): void {
    main = open(mainUrl);
  }

  /** The main socket stays open until the direct one has announced its format, so a playing line always has a client. */
  function connectDirect(target: string): void {
    const socket = open(target);
    direct = socket;
    directTimer = setTimeout(() => lost(socket), RADIO_AUDIO_DIRECT_TIMEOUT_MS);
  }

  function resume(): void {
    if (context.state !== "running") void context.resume().catch(() => undefined);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    clearTimeout(retryTimer);
    for (const gesture of GESTURES) gestures.removeEventListener(gesture, resume, true);
    context.onstatechange = null;
    release(direct);
    release(main);
    scheduler.clear();
    void context.close().catch(() => undefined);
  }

  context.onstatechange = () => {
    if (context.state !== "running") scheduler.clear();
    for (const socket of formatted) reportReady(socket);
  };
  for (const gesture of GESTURES) gestures.addEventListener(gesture, resume, true);
  connectMain();
  return { dispose };
}
